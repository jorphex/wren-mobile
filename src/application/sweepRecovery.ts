import type { SQLiteDatabase } from "expo-sqlite";

import { computeRpcConfigFingerprint } from "../adapters/rpc/router";
import {
  listSweepReconciliationCandidates,
  settleSweepCallReceipt,
  type SweepOperationRecord,
  type SweepReconciliationCandidate,
} from "../adapters/sqlite/sweepOperations";
import { readEvmChainRegistry } from "../adapters/sqlite/chains";
import {
  readTransactionOperationForObservation,
  transactionRpcReference,
} from "../adapters/sqlite/transactionOperations";
import {
  parseTransactionBlockEvidence,
  parseTransactionReceiptEvidence,
  type TransactionReceiptEvidence,
} from "../domain/transactionActivity";
import type { EvmChainConfig } from "../domain/chain";
import type { RpcPort, RpcReadSession } from "../ports/rpc";

const METHODS = ["eth_getTransactionReceipt", "eth_getBlockByNumber"] as const;

export interface SweepRecoveryDependencies {
  readonly database: SQLiteDatabase;
  /** Creates a configured-RPC port only after the persisted chain is re-admitted. */
  readonly createRpc: (chain: EvmChainConfig) => RpcPort;
  readonly nowMs: () => number;
  readonly sweepId?: SweepOperationRecord["sweepId"];
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}

function validTime(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) > 0;
}

function close(session: RpcReadSession | undefined): void {
  try {
    session?.close();
  } catch {
    // Network cleanup has no settlement authority.
  }
}

function cancel(rpc: RpcPort): void {
  try {
    rpc.cancelPending();
  } catch {
    // Network cleanup has no settlement authority.
  }
}

function sameReceipt(
  left: TransactionReceiptEvidence,
  right: TransactionReceiptEvidence,
): boolean {
  return (
    left.transactionHash === right.transactionHash &&
    left.status === right.status &&
    left.blockNumber === right.blockNumber &&
    left.blockHash === right.blockHash
  );
}

async function currentConfiguredChain(
  database: SQLiteDatabase,
  candidate: SweepReconciliationCandidate,
): Promise<EvmChainConfig | null> {
  try {
    const registry = await readEvmChainRegistry(database);
    const chain = registry.chains.find((item) => item.id === candidate.chainId);
    if (!chain?.enabled) return null;
    const fingerprint = computeRpcConfigFingerprint({
      chainId: chain.id,
      endpoints: chain.rpcEndpoints,
    });
    return fingerprint === candidate.configFingerprint ? chain : null;
  } catch {
    return null;
  }
}

function atOrBefore(left: string, right: string): boolean {
  try {
    return BigInt(left) <= BigInt(right);
  } catch {
    return false;
  }
}

/**
 * Foreground/restart receipt reconciliation. It can record an exact receipt
 * but can never quote, sign, resend, or begin the next sequential Sweep call.
 */
export async function recoverAdmittedSweepOperations(
  dependencies: SweepRecoveryDependencies,
): Promise<number> {
  const start = dependencies.nowMs();
  if (!validTime(start)) throw new Error("Invalid Sweep recovery clock");
  const timeoutMs = dependencies.timeoutMs ?? 30_000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 30_000)
    throw new Error("Invalid Sweep recovery timeout");
  if (dependencies.signal?.aborted) return 0;
  const deadline = new AbortController();
  const activeRpcs = new Set<RpcPort>();
  const abort = () => {
    deadline.abort();
    for (const rpc of activeRpcs) cancel(rpc);
  };
  dependencies.signal?.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(abort, timeoutMs);
  let reconciled = 0;
  try {
    const candidates = await listSweepReconciliationCandidates(
      dependencies.database,
      dependencies.sweepId,
    );
    if (deadline.signal.aborted) return 0;
    for (const candidate of candidates) {
      if (deadline.signal.aborted) break;
      const initialChain = await currentConfiguredChain(
        dependencies.database,
        candidate,
      );
      if (initialChain === null) continue;
      let rpc: RpcPort | undefined;
      let session: RpcReadSession | undefined;
      try {
        rpc = dependencies.createRpc(initialChain);
        if (
          rpc.getChainId() !== candidate.chainId ||
          rpc.getConfigFingerprint() !== candidate.configFingerprint
        ) {
          continue;
        }
        activeRpcs.add(rpc);
        const operation = await readTransactionOperationForObservation(
          dependencies.database,
          candidate.operationId,
        );
        if (
          !operation ||
          operation.chainId !== candidate.chainId ||
          operation.configFingerprint !== candidate.configFingerprint ||
          operation.hash !== candidate.transactionHash
        )
          continue;
        const referenceBlock = transactionRpcReference(operation);
        if (!referenceBlock || deadline.signal.aborted) continue;
        session = await rpc.openReadSession(METHODS, { referenceBlock });
        const firstValue = await session.request("eth_getTransactionReceipt", [
          candidate.transactionHash,
        ]);
        if (deadline.signal.aborted) continue;
        const first = parseTransactionReceiptEvidence(
          firstValue,
          candidate.transactionHash,
        );
        if (first === null) continue;
        const firstSafe = parseTransactionBlockEvidence(
          await session.request("eth_getBlockByNumber", ["safe", false]),
        );
        if (!atOrBefore(first.blockNumber, firstSafe.number)) continue;
        const firstBlock = parseTransactionBlockEvidence(
          await session.request("eth_getBlockByNumber", [
            first.blockNumber,
            false,
          ]),
        );
        if (
          firstBlock.number !== first.blockNumber ||
          firstBlock.hash !== first.blockHash
        )
          continue;
        const secondValue = await session.request("eth_getTransactionReceipt", [
          candidate.transactionHash,
        ]);
        if (deadline.signal.aborted) continue;
        const second = parseTransactionReceiptEvidence(
          secondValue,
          candidate.transactionHash,
        );
        if (second === null || !sameReceipt(first, second)) continue;
        const finalSafe = parseTransactionBlockEvidence(
          await session.request("eth_getBlockByNumber", ["safe", false]),
        );
        if (!atOrBefore(second.blockNumber, finalSafe.number)) continue;
        const finalBlock = parseTransactionBlockEvidence(
          await session.request("eth_getBlockByNumber", [
            second.blockNumber,
            false,
          ]),
        );
        if (
          finalBlock.number !== second.blockNumber ||
          finalBlock.hash !== second.blockHash
        )
          continue;
        const finalChain = await currentConfiguredChain(
          dependencies.database,
          candidate,
        );
        const finalTime = dependencies.nowMs();
        if (
          !validTime(finalTime) ||
          deadline.signal.aborted ||
          finalChain === null
        ) {
          continue;
        }
        await settleSweepCallReceipt(dependencies.database, {
          sweepId: candidate.sweepId,
          callIndex: candidate.callIndex,
          receipt: {
            transactionHash: second.transactionHash,
            status: second.status === 1 ? "0x1" : "0x0",
            blockNumber: second.blockNumber,
            blockHash: second.blockHash,
          },
          updatedAt: Math.max(finalTime, candidate.updatedAt + 1),
        });
        reconciled += 1;
      } catch {
        // Missing, moved, malformed, or stale evidence stays pending for a
        // later explicit recovery run. It never triggers a resubmission.
      } finally {
        close(session);
        if (rpc) {
          activeRpcs.delete(rpc);
          cancel(rpc);
        }
      }
    }
    return reconciled;
  } finally {
    clearTimeout(timer);
    dependencies.signal?.removeEventListener("abort", abort);
    for (const rpc of activeRpcs) cancel(rpc);
  }
}
