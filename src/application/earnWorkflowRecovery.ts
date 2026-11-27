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
import {
  parseTransactionBlockEvidence,
  parseTransactionReceiptEvidence,
} from "../domain/transactionActivity";
import {
  readTransactionOperationForObservation,
  recoverRestoredTransactionOperations,
  transactionRpcReference,
} from "../adapters/sqlite/transactionOperations";
import type { EvmChainConfig } from "../domain/chain";
import type { RpcPort, RpcReadSession } from "../ports/rpc";

const METHODS = ["eth_getTransactionReceipt", "eth_getBlockByNumber"] as const;
const RECOVERY_TIMEOUT_MS = 30_000;

interface EarnWorkflowLocalRecoveryInput {
  readonly database: SQLiteDatabase;
  readonly nowMs: () => number;
}

interface EarnWorkflowForegroundReceiptInput extends EarnWorkflowLocalRecoveryInput {
  readonly createRpc: (chain: EvmChainConfig) => RpcPort;
  readonly signal?: AbortSignal;
}

type ReceiptCandidate = Awaited<
  ReturnType<typeof listEarnWorkflowReconciliationCandidates>
>[number];

function recoveryTime(nowMs: () => number): number {
  const now = nowMs();
  if (!Number.isSafeInteger(now) || now <= 0)
    throw new Error("Invalid Earn recovery clock");
  return now;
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
): string | null {
  const chain = registry.chains.find((candidate) => candidate.id === chainId);
  if (!chain || !chain.enabled) return null;
  return computeRpcConfigFingerprint({
    chainId: chain.id,
    endpoints: chain.rpcEndpoints,
  });
}

/**
 * Establishes the process-restart invariant before product consumers mount.
 * Generic outbox recovery must run first so Earn associations can mirror its
 * interrupted/uncertain result. This is the only startup owner of that generic
 * recovery pass; it never opens an RPC session or resumes wallet authority.
 */
export async function recoverEarnWorkflowStartupState(
  input: EarnWorkflowLocalRecoveryInput,
): Promise<void> {
  const nowMs = () => recoveryTime(input.nowMs);
  await recoverRestoredTransactionOperations(input.database, nowMs);
  for (const step of await listEarnWorkflowPendingSteps(input.database)) {
    const current =
      step.state === "signed"
        ? step
        : await reconcileEarnWorkflowOutboxState(
            input.database,
            step.workflowId,
            step.stepIndex,
            nowMs(),
          );
    if (current.state === "signed") {
      await cancelSignedEarnWorkflowStepOnRestart(
        input.database,
        step.workflowId,
        step.stepIndex,
        nowMs(),
      );
    }
  }
}

/**
 * Receipt-only reconciliation for an exact configured chain. Reviewing,
 * signed, and submitting rows are outside this function's authority, so a
 * foreground work signal cannot interrupt a live in-process operation.
 */
async function recoverChainReceipts(
  input: EarnWorkflowForegroundReceiptInput,
  chain: EvmChainConfig,
  candidates: readonly ReceiptCandidate[],
): Promise<number> {
  recoveryTime(input.nowMs);
  if (input.signal?.aborted) return 0;
  const rpc = input.createRpc(chain);
  const deadline = new AbortController();
  const cancelRpc = () => {
    try {
      rpc.cancelPending();
    } catch {
      /* best effort */
    }
  };
  const abortRpc = () => {
    deadline.abort();
    cancelRpc();
  };
  input.signal?.addEventListener("abort", abortRpc, { once: true });
  if (input.signal?.aborted) abortRpc();
  const timer = setTimeout(abortRpc, RECOVERY_TIMEOUT_MS);
  let reconciled = 0;
  try {
    for (const candidate of candidates) {
      if (deadline.signal.aborted) break;
      const before = configuredFingerprint(
        await readEvmChainRegistry(input.database),
        candidate.chainId,
      );
      if (
        deadline.signal.aborted ||
        before !== candidate.configFingerprint ||
        rpc.getChainId() !== candidate.chainId ||
        rpc.getConfigFingerprint() !== before
      )
        continue;
      let session: RpcReadSession | undefined;
      try {
        const operation = await readTransactionOperationForObservation(
          input.database,
          candidate.operationId,
        );
        if (
          !operation ||
          operation.chainId !== candidate.chainId ||
          operation.configFingerprint !== before ||
          operation.hash !== candidate.transactionHash
        )
          continue;
        const referenceBlock = transactionRpcReference(operation);
        if (!referenceBlock || deadline.signal.aborted) continue;
        session = await rpc.openReadSession(METHODS, { referenceBlock });
        if (deadline.signal.aborted) continue;
        const receipt = parseTransactionReceiptEvidence(
          await session.request("eth_getTransactionReceipt", [
            candidate.transactionHash,
          ]),
          candidate.transactionHash,
        );
        if (!receipt || deadline.signal.aborted) continue;
        const block = parseTransactionBlockEvidence(
          await session.request("eth_getBlockByNumber", [
            receipt.blockNumber,
            false,
          ]),
        );
        if (
          block.number !== receipt.blockNumber ||
          block.hash !== receipt.blockHash ||
          deadline.signal.aborted
        )
          continue;
        const reread = parseTransactionReceiptEvidence(
          await session.request("eth_getTransactionReceipt", [
            candidate.transactionHash,
          ]),
          candidate.transactionHash,
        );
        if (
          deadline.signal.aborted ||
          reread === null ||
          reread.status !== receipt.status ||
          reread.blockNumber !== receipt.blockNumber ||
          reread.blockHash !== receipt.blockHash
        )
          continue;
        const finalNow = input.nowMs();
        const after = configuredFingerprint(
          await readEvmChainRegistry(input.database),
          candidate.chainId,
        );
        if (
          deadline.signal.aborted ||
          !Number.isSafeInteger(finalNow) ||
          finalNow <= 0 ||
          after !== before ||
          rpc.getConfigFingerprint() !== before
        )
          continue;
        await settleEarnWorkflowStep(input.database, {
          workflowId: candidate.workflowId,
          stepIndex: candidate.stepIndex,
          status: receipt.status === 1 ? "0x1" : "0x0",
          blockNumber: receipt.blockNumber,
          blockHash: receipt.blockHash,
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
    if (!deadline.signal.aborted) cancelRpc();
  }
}

/**
 * One strictly receipt-only foreground pass using the enabled configuration
 * belonging to each distinct persisted workflow chain. Reviewing, signed, and
 * submitting rows are not reconciliation candidates and cannot be mutated.
 */
export async function recoverEarnWorkflowForegroundReceipts(
  input: EarnWorkflowForegroundReceiptInput,
): Promise<number> {
  if (input.signal?.aborted) return 0;
  const candidates = await listEarnWorkflowReconciliationCandidates(
    input.database,
  );
  if (!candidates.length || input.signal?.aborted) return 0;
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
    reconciled += await recoverChainReceipts(
      input,
      chain,
      candidates.filter((candidate) => candidate.chainId === chainId),
    );
  }
  return reconciled;
}
