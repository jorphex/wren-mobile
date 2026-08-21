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
import { recoverRestoredTransactionOperations } from "../adapters/sqlite/transactionOperations";
import type { RpcPort, RpcReadSession } from "../ports/rpc";

const HASH = /^0x[0-9a-f]{64}$/;
const QUANTITY = /^0x(?:0|[1-9a-f][0-9a-f]*)$/;
const METHODS = ["eth_getTransactionReceipt", "eth_getBlockByNumber"] as const;

function close(session: RpcReadSession | undefined) {
  try {
    session?.close();
  } catch {
    /* best effort */
  }
}

function configuredFingerprint(
  registry: Awaited<ReturnType<typeof readEvmChainRegistry>>,
): `0x${string}` | null {
  const mainnet = registry.chains.find((chain) => chain.id === "eip155:1");
  if (!mainnet || !mainnet.enabled) return null;
  return computeRpcConfigFingerprint({
    chainId: mainnet.id,
    endpoints: mainnet.rpcEndpoints,
  }) as `0x${string}`;
}

/** Restart-only reconciliation. It never prepares, signs, retries, or sends. */
export async function recoverEarnWorkflowOperations(input: {
  readonly database: SQLiteDatabase;
  readonly rpc: RpcPort;
  readonly nowMs: () => number;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}): Promise<number> {
  const now = input.nowMs();
  if (!Number.isSafeInteger(now) || now <= 0)
    throw new Error("Invalid Earn recovery clock");
  const timeoutMs = input.timeoutMs ?? 30_000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 30_000)
    throw new Error("Invalid Earn recovery timeout");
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
    await recoverRestoredTransactionOperations(input.database, input.nowMs);
    for (const step of await listEarnWorkflowPendingSteps(input.database)) {
      if (deadline.signal.aborted) return reconciled;
      try {
        if (step.state === "signed") {
          await cancelSignedEarnWorkflowStepOnRestart(
            input.database,
            step.workflowId,
            step.stepIndex,
            input.nowMs(),
          );
        } else {
          const reconciledStep = await reconcileEarnWorkflowOutboxState(
            input.database,
            step.workflowId,
            step.stepIndex,
            input.nowMs(),
          );
          if (reconciledStep.state === "signed") {
            await cancelSignedEarnWorkflowStepOnRestart(
              input.database,
              step.workflowId,
              step.stepIndex,
              input.nowMs(),
            );
          }
        }
      } catch (error) {
        if (step.state === "signed") throw error;
        /* stale row */
      }
    }
    for (const candidate of await listEarnWorkflowReconciliationCandidates(
      input.database,
    )) {
      if (deadline.signal.aborted) break;
      const before = configuredFingerprint(
        await readEvmChainRegistry(input.database),
      );
      if (
        !before ||
        before !== candidate.configFingerprint ||
        input.rpc.getChainId() !== "eip155:1" ||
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
