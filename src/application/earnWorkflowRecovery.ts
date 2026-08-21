import type { SQLiteDatabase } from "expo-sqlite";

import { computeRpcConfigFingerprint } from "../adapters/rpc/router";
import {
  listEarnWorkflowPendingSteps,
  listEarnWorkflowReconciliationCandidates,
  cancelSignedEarnWorkflowStepOnRestart,
  reconcileEarnWorkflowOutboxState,
  settleEarnWorkflowStep,
} from "../adapters/sqlite/earnWorkflowOperations";
import { readEvmChainRegistry } from "../adapters/sqlite/chains";
import type { EarnWorkflowChainId } from "../domain/earnWorkflow";
import { recoverRestoredTransactionOperations } from "../adapters/sqlite/transactionOperations";
import type { EvmChainConfig } from "../domain/chain";
import type { RpcPort, RpcReadSession } from "../ports/rpc";

const HASH = /^0x[0-9a-f]{64}$/;
const QUANTITY = /^0x(?:0|[1-9a-f][0-9a-f]*)$/;
const METHODS = ["eth_getTransactionReceipt", "eth_getBlockByNumber"] as const;

interface EarnWorkflowLocalRecoveryInput {
  readonly database: SQLiteDatabase;
  readonly nowMs: () => number;
  readonly signal?: AbortSignal;
}

interface EarnWorkflowReceiptRecoveryInput extends EarnWorkflowLocalRecoveryInput {
  readonly rpc: RpcPort;
  readonly timeoutMs?: number;
}

function recoveryTime(nowMs: () => number): number {
  const now = nowMs();
  if (!Number.isSafeInteger(now) || now <= 0)
    throw new Error("Invalid Earn recovery clock");
  return now;
}

function recoveryTimeout(timeoutMs: number | undefined): number {
  const value = timeoutMs ?? 30_000;
  if (!Number.isSafeInteger(value) || value <= 0 || value > 30_000)
    throw new Error("Invalid Earn recovery timeout");
  return value;
}

function close(session: RpcReadSession | undefined) {
  try {
    session?.close();
  } catch {
    /* best effort */
  }
}

function configuredFingerprint(
  registry: Awaited<ReturnType<typeof readEvmChainRegistry>>,
  chainId: EarnWorkflowChainId,
): `0x${string}` | null {
  const chain = registry.chains.find((candidate) => candidate.id === chainId);
  if (!chain || !chain.enabled) return null;
  return computeRpcConfigFingerprint({
    chainId: chain.id,
    endpoints: chain.rpcEndpoints,
  }) as `0x${string}`;
}

/**
 * Establishes the process-restart invariant before product consumers mount.
 * Generic outbox recovery must run first so Earn associations can mirror its
 * interrupted/uncertain result. This is the only startup owner of that generic
 * recovery pass; it never opens an RPC session or resumes wallet authority.
 * A false result is reserved for compatibility callers that provide a signal.
 */
export async function recoverEarnWorkflowStartupState(
  input: EarnWorkflowLocalRecoveryInput,
): Promise<boolean> {
  if (input.signal?.aborted) return false;
  const nowMs = () => recoveryTime(input.nowMs);
  await recoverRestoredTransactionOperations(input.database, nowMs);
  if (input.signal?.aborted) return false;
  for (const step of await listEarnWorkflowPendingSteps(input.database)) {
    if (input.signal?.aborted) return false;
    if (step.state === "signed") {
      await cancelSignedEarnWorkflowStepOnRestart(
        input.database,
        step.workflowId,
        step.stepIndex,
        nowMs(),
      );
    } else {
      const reconciledStep = await reconcileEarnWorkflowOutboxState(
        input.database,
        step.workflowId,
        step.stepIndex,
        nowMs(),
      );
      if (reconciledStep.state === "signed") {
        await cancelSignedEarnWorkflowStepOnRestart(
          input.database,
          step.workflowId,
          step.stepIndex,
          nowMs(),
        );
      }
    }
  }
  return input.signal?.aborted !== true;
}

/** Compatibility name for explicit restart recovery callers. */
export async function recoverEarnWorkflowLocalState(
  input: EarnWorkflowLocalRecoveryInput,
): Promise<boolean> {
  return recoverEarnWorkflowStartupState(input);
}

/**
 * Receipt-only reconciliation for an exact configured chain. Reviewing,
 * signed, and submitting rows are outside this function's authority, so a
 * foreground work signal cannot interrupt a live in-process operation.
 */
export async function recoverEarnWorkflowReceipts(
  input: EarnWorkflowReceiptRecoveryInput,
): Promise<number> {
  recoveryTime(input.nowMs);
  const timeoutMs = recoveryTimeout(input.timeoutMs);
  if (input.signal?.aborted) return 0;
  const deadline = new AbortController();
  const abortRpc = () => {
    deadline.abort();
    try {
      input.rpc.cancelPending();
    } catch {
      /* best effort */
    }
  };
  input.signal?.addEventListener("abort", abortRpc, { once: true });
  const timer = setTimeout(abortRpc, timeoutMs);
  let reconciled = 0;
  try {
    for (const candidate of await listEarnWorkflowReconciliationCandidates(
      input.database,
    )) {
      if (deadline.signal.aborted) break;
      const before = configuredFingerprint(
        await readEvmChainRegistry(input.database),
        candidate.chainId,
      );
      if (
        !before ||
        before !== candidate.configFingerprint ||
        input.rpc.getChainId() !== candidate.chainId ||
        input.rpc.getConfigFingerprint() !== before
      )
        continue;
      let session: RpcReadSession | undefined;
      try {
        session = await input.rpc.openReadSession(METHODS);
        if (deadline.signal.aborted) continue;
        const receipt = await session.request("eth_getTransactionReceipt", [
          candidate.transactionHash,
        ]);
        if (!receipt || typeof receipt !== "object" || Array.isArray(receipt))
          continue;
        const row = receipt as Record<string, unknown>;
        if (
          row.transactionHash !== candidate.transactionHash ||
          (row.status !== "0x0" && row.status !== "0x1") ||
          typeof row.blockNumber !== "string" ||
          !QUANTITY.test(row.blockNumber) ||
          typeof row.blockHash !== "string" ||
          !HASH.test(row.blockHash)
        )
          continue;
        const block = await session.request("eth_getBlockByNumber", [
          row.blockNumber,
          false,
        ]);
        if (
          !block ||
          typeof block !== "object" ||
          Array.isArray(block) ||
          (block as Record<string, unknown>).hash !== row.blockHash
        )
          continue;
        const reread = await session.request("eth_getTransactionReceipt", [
          candidate.transactionHash,
        ]);
        if (
          JSON.stringify(receipt) !== JSON.stringify(reread) ||
          deadline.signal.aborted
        )
          continue;
        const finalNow = input.nowMs();
        const after = configuredFingerprint(
          await readEvmChainRegistry(input.database),
          candidate.chainId,
        );
        if (
          !Number.isSafeInteger(finalNow) ||
          finalNow <= 0 ||
          after !== before ||
          input.rpc.getConfigFingerprint() !== before
        )
          continue;
        await settleEarnWorkflowStep(input.database, {
          workflowId: candidate.workflowId,
          stepIndex: candidate.stepIndex,
          status: row.status,
          blockNumber: row.blockNumber,
          blockHash: row.blockHash,
          transactionHash: candidate.transactionHash,
          updatedAt: finalNow,
        });
        reconciled += 1;
      } catch {
        // Uncertain data stays durable and is retried only by a future recovery run.
      } finally {
        close(session);
      }
    }
    return reconciled;
  } finally {
    clearTimeout(timer);
    input.signal?.removeEventListener("abort", abortRpc);
  }
}

/**
 * Compatibility composition for callers that explicitly request a complete
 * restart pass. Mounted UI monitors must use the receipt-only foreground API.
 */
export async function recoverEarnWorkflowOperations(
  input: EarnWorkflowReceiptRecoveryInput,
): Promise<number> {
  recoveryTimeout(input.timeoutMs);
  const completed = await recoverEarnWorkflowStartupState(input);
  if (!completed || input.signal?.aborted) return 0;
  return recoverEarnWorkflowReceipts(input);
}

interface EarnWorkflowForegroundReceiptInput extends EarnWorkflowLocalRecoveryInput {
  readonly createRpc: (chain: EvmChainConfig) => RpcPort;
}

/**
 * One strictly receipt-only foreground pass using the enabled configuration
 * belonging to each distinct persisted workflow chain. Reviewing, signed, and
 * submitting rows are not reconciliation candidates and cannot be mutated.
 */
export async function recoverEarnWorkflowForegroundReceipts(
  input: EarnWorkflowForegroundReceiptInput,
): Promise<number> {
  const candidates = await listEarnWorkflowReconciliationCandidates(
    input.database,
  );
  if (input.signal?.aborted) return 0;
  const registry = await readEvmChainRegistry(input.database);
  const chainIds = [
    ...new Set(candidates.map((candidate) => candidate.chainId)),
  ];
  let reconciled = 0;
  for (const chainId of chainIds) {
    if (input.signal?.aborted) return reconciled;
    const chain = registry.chains.find(
      (candidate) => candidate.id === chainId && candidate.enabled,
    );
    if (!chain) continue;
    const rpc = input.createRpc(chain);
    try {
      reconciled += await recoverEarnWorkflowReceipts({
        database: input.database,
        rpc,
        nowMs: input.nowMs,
        ...(input.signal === undefined ? {} : { signal: input.signal }),
      });
    } finally {
      rpc.cancelPending();
    }
  }
  return reconciled;
}

/** Compatibility name; foreground authority remains strictly receipt-only. */
export async function recoverEarnWorkflowForegroundPass(
  input: EarnWorkflowForegroundReceiptInput,
): Promise<number> {
  return recoverEarnWorkflowForegroundReceipts(input);
}
