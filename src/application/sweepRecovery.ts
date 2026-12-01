import type { SQLiteDatabase } from "expo-sqlite";
import { Transaction } from "ethers";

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
  type TransactionOperation,
} from "../adapters/sqlite/transactionOperations";
import { anchoredStateSelector, parseRpcQuantity } from "../domain/rpcEvidence";
import {
  parseTransactionBlockEvidence,
  parseTransactionReceiptEvidence,
  type TransactionBlockEvidence,
  type TransactionReceiptEvidence,
} from "../domain/transactionActivity";
import type { EvmChainConfig } from "../domain/chain";
import type { RpcPort, RpcReadSession } from "../ports/rpc";

export interface SweepRecoveryDependencies {
  readonly database: SQLiteDatabase;
  /** Creates a port for the saved configuration of the persisted chain. */
  readonly createRpc: (chain: EvmChainConfig) => RpcPort;
  readonly nowMs: () => number;
  readonly sweepId?: SweepOperationRecord["sweepId"];
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}

interface SweepRecoveryResult {
  readonly reconciled: number;
  readonly nonceConsumedOperationId:
    SweepReconciliationCandidate["operationId"] | null;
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

async function readRecoveryRpcScope(
  database: SQLiteDatabase,
  chainId: EvmChainConfig["id"],
) {
  try {
    const registry = await readEvmChainRegistry(database);
    const chain = registry.chains.find((item) => item.id === chainId);
    if (!chain?.enabled) return null;
    const fingerprint = computeRpcConfigFingerprint({
      chainId: chain.id,
      endpoints: chain.rpcEndpoints,
    });
    return { chain, fingerprint };
  } catch {
    return null;
  }
}

function blockAtOrBefore(
  first: TransactionBlockEvidence,
  last: TransactionBlockEvidence,
): boolean {
  return first.number === last.number
    ? first.hash === last.hash
    : BigInt(first.number) < BigInt(last.number);
}

async function isSweepNonceConsumed(
  session: RpcReadSession,
  operation: TransactionOperation,
  recheckMissingReceiptFor: string | undefined,
): Promise<boolean> {
  const safe = parseTransactionBlockEvidence(
    await session.request("eth_getBlockByNumber", ["safe", false]),
  );
  const nextNonce = parseRpcQuantity(
    await session.request("eth_getTransactionCount", [
      operation.signerAddress,
      anchoredStateSelector(safe.hash),
    ]),
  );
  if (
    nextNonce <= BigInt(Transaction.from(operation.unsignedTransaction).nonce)
  )
    return false;
  if (
    recheckMissingReceiptFor !== undefined &&
    (await session.request("eth_getTransactionReceipt", [
      recheckMissingReceiptFor,
    ])) !== null
  )
    return false;
  const finalSafe = parseTransactionBlockEvidence(
    await session.request("eth_getBlockByNumber", ["safe", false]),
  );
  if (!blockAtOrBefore(safe, finalSafe)) return false;
  const canonical = parseTransactionBlockEvidence(
    await session.request("eth_getBlockByNumber", [safe.number, false]),
  );
  return canonical.number === safe.number && canonical.hash === safe.hash;
}

/**
 * Foreground/restart receipt reconciliation. It can record an exact receipt
 * but can never quote, sign, resend, or begin the next sequential Sweep call.
 */
export async function recoverAdmittedSweepOperations(
  dependencies: SweepRecoveryDependencies,
): Promise<SweepRecoveryResult> {
  const start = dependencies.nowMs();
  if (!validTime(start)) throw new Error("Invalid Sweep recovery clock");
  const timeoutMs = dependencies.timeoutMs ?? 30_000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 30_000)
    throw new Error("Invalid Sweep recovery timeout");
  const noProgress = { reconciled: 0, nonceConsumedOperationId: null } as const;
  if (dependencies.signal?.aborted) return noProgress;
  const deadline = new AbortController();
  const activeRpcs = new Set<RpcPort>();
  const abort = () => {
    deadline.abort();
    for (const rpc of activeRpcs) cancel(rpc);
  };
  dependencies.signal?.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(abort, timeoutMs);
  let reconciled = 0;
  let nonceConsumedOperationId: SweepRecoveryResult["nonceConsumedOperationId"] =
    null;
  try {
    const candidates = await listSweepReconciliationCandidates(
      dependencies.database,
      dependencies.sweepId,
    );
    if (deadline.signal.aborted) return noProgress;
    for (const candidate of candidates) {
      if (deadline.signal.aborted) break;
      const scope = await readRecoveryRpcScope(
        dependencies.database,
        candidate.chainId,
      );
      if (!scope) continue;
      const originalRpc = scope.fingerprint === candidate.configFingerprint;
      if (!originalRpc && dependencies.sweepId === undefined) continue;
      let rpc: RpcPort | undefined;
      let session: RpcReadSession | undefined;
      try {
        rpc = dependencies.createRpc(scope.chain);
        if (
          rpc.getChainId() !== candidate.chainId ||
          rpc.getConfigFingerprint() !== scope.fingerprint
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
        const methods = ["eth_getBlockByNumber"];
        if (originalRpc) methods.push("eth_getTransactionReceipt");
        if (dependencies.sweepId) methods.push("eth_getTransactionCount");
        session = await rpc.openReadSession(methods, { referenceBlock });
        const first = originalRpc
          ? parseTransactionReceiptEvidence(
              await session.request("eth_getTransactionReceipt", [
                candidate.transactionHash,
              ]),
              candidate.transactionHash,
            )
          : null;
        if (deadline.signal.aborted) continue;
        if (first === null) {
          // An edited RPC can support a fresh plan through nonce evidence.
          // Only the recorded RPC configuration can settle the original call.
          if (
            dependencies.sweepId &&
            (await isSweepNonceConsumed(
              session,
              operation,
              originalRpc ? candidate.transactionHash : undefined,
            )) &&
            !deadline.signal.aborted &&
            (
              await readRecoveryRpcScope(
                dependencies.database,
                candidate.chainId,
              )
            )?.fingerprint === scope.fingerprint &&
            !deadline.signal.aborted
          ) {
            nonceConsumedOperationId = candidate.operationId;
          }
          continue;
        }
        const firstSafe = parseTransactionBlockEvidence(
          await session.request("eth_getBlockByNumber", ["safe", false]),
        );
        const receiptBlock = {
          number: first.blockNumber,
          hash: first.blockHash,
        };
        if (!blockAtOrBefore(receiptBlock, firstSafe)) continue;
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
        if (!blockAtOrBefore(firstSafe, finalSafe)) continue;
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
        const finalScope = await readRecoveryRpcScope(
          dependencies.database,
          candidate.chainId,
        );
        const finalTime = dependencies.nowMs();
        if (
          !validTime(finalTime) ||
          deadline.signal.aborted ||
          finalScope?.fingerprint !== scope.fingerprint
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
    return { reconciled, nonceConsumedOperationId };
  } finally {
    clearTimeout(timer);
    dependencies.signal?.removeEventListener("abort", abort);
    for (const rpc of activeRpcs) cancel(rpc);
  }
}
