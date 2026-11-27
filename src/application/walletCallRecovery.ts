import type { SQLiteDatabase } from "expo-sqlite";

import { computeRpcConfigFingerprint, RpcRouter } from "../adapters/rpc/router";
import {
  listWalletCallReconciliationCandidates,
  reconcileWalletCallOperation,
  settleWalletCallOperation,
  type WalletCallReconciliationCandidate,
} from "../adapters/sqlite/walletCallOperations";
import { readEvmChainRegistry } from "../adapters/sqlite/chains";
import { transactionRpcReference } from "../adapters/sqlite/transactionOperations";
import type { EvmChainConfig } from "../domain/chain";
import {
  createWalletCallReceipt,
  type WalletCallReceipt,
} from "../domain/walletCallReceipt";
import {
  sameWalletCallStatusScope,
  type WalletCallStatusScope,
} from "../domain/walletCallStatus";
import type { RpcPort, RpcReadSession } from "../ports/rpc";

const METHODS = ["eth_getTransactionReceipt", "eth_getBlockByNumber"] as const;

export interface WalletCallRecoveryDependencies {
  readonly database: SQLiteDatabase;
  readonly nowSeconds: () => number;
  /** Injectable only for focused tests; production creates the configured router. */
  readonly createRouter?: (chain: EvmChainConfig) => RpcPort;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  /** Optional exact live-session status lookup; never broadens durable scope. */
  readonly target?: Readonly<{
    readonly scope: WalletCallStatusScope;
    readonly id: string;
  }>;
  readonly readCandidates?: (
    database: SQLiteDatabase,
    nowSeconds: number,
  ) => Promise<readonly WalletCallReconciliationCandidate[]>;
  readonly readRegistry?: (
    database: SQLiteDatabase,
  ) => Promise<Readonly<{ readonly chains: readonly EvmChainConfig[] }>>;
  readonly reconcile?: typeof reconcileWalletCallOperation;
  readonly settleOffchain?: typeof settleWalletCallOperation;
}

export interface WalletCallRecoveryResult {
  readonly inspected: number;
  readonly reconciled: number;
}

function validClock(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function sameConfig(left: EvmChainConfig, right: EvmChainConfig): boolean {
  return (
    computeRpcConfigFingerprint({
      chainId: left.id,
      endpoints: left.rpcEndpoints,
    }) ===
    computeRpcConfigFingerprint({
      chainId: right.id,
      endpoints: right.rpcEndpoints,
    })
  );
}

function receipt(
  value: unknown,
  expectedHash: string,
): WalletCallReceipt | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  const row = value as Record<string, unknown>;
  if (row.transactionHash !== expectedHash) return;
  try {
    return createWalletCallReceipt({
      logs: row.logs,
      status: row.status,
      blockHash: row.blockHash,
      blockNumber: row.blockNumber,
      gasUsed: row.gasUsed,
      transactionHash: expectedHash,
    });
  } catch {
    return;
  }
}

function anchoredBlock(value: unknown, expected: WalletCallReceipt): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return row.number === expected.blockNumber && row.hash === expected.blockHash;
}

function safeClose(session: RpcReadSession | undefined) {
  try {
    session?.close();
  } catch {
    /* cancellation is best effort */
  }
}

const activeBundles = new Set<string>();
const activeScopes = new Set<string>();

function activeScopeKey(scope: WalletCallStatusScope): string {
  return `${scope.topic}\u0000${scope.account}\u0000${scope.chainId}`;
}

function activeKey(scope: WalletCallStatusScope, id: string): string {
  return `${scope.topic}\u0000${scope.account}\u0000${scope.chainId}\u0000${id}`;
}

/** Excludes the narrow in-process review/sign/submit window from restart recovery. */
export function setWalletCallBundleProcessActive(
  scope: WalletCallStatusScope,
  id: string,
  active: boolean,
): void {
  const key = activeKey(scope, id);
  if (active) activeBundles.add(key);
  else activeBundles.delete(key);
}

/** Covers the narrow durable-admission commit before its generated id is known. */
export function setWalletCallScopeProcessActive(
  scope: WalletCallStatusScope,
  active: boolean,
): void {
  const key = activeScopeKey(scope);
  if (active) activeScopes.add(key);
  else activeScopes.delete(key);
}

async function boundedRequest(
  session: RpcReadSession,
  method: string,
  params: unknown,
  signal: AbortSignal | undefined,
): Promise<unknown | undefined> {
  if (signal?.aborted) return;
  let remove = () => undefined;
  const aborted = new Promise<undefined>((resolve) => {
    const listener = () => resolve(undefined);
    signal?.addEventListener("abort", listener, { once: true });
    remove = () => {
      signal?.removeEventListener("abort", listener);
    };
  });
  try {
    return await Promise.race([session.request(method, params), aborted]);
  } catch {
    return;
  } finally {
    remove();
  }
}

function terminal(
  candidate: WalletCallReconciliationCandidate,
  receipts: readonly WalletCallReceipt[],
): 200 | 500 | 600 | undefined {
  if (receipts.length === 0) return;
  const successes = receipts.filter((item) => item.status === "0x1").length;
  if (successes === receipts.length && receipts.length === candidate.callCount)
    return 200;
  if (successes === 0) return 500;
  return 600;
}

async function observeCandidate(
  rpc: RpcPort,
  candidate: WalletCallReconciliationCandidate,
  signal: AbortSignal | undefined,
): Promise<readonly WalletCallReceipt[] | undefined> {
  if (signal?.aborted) return;
  const chainId = candidate.scope.chainId;
  const referenceBlock = transactionRpcReference({
    chainId,
    ...candidate.operations[0],
  });
  if (
    !referenceBlock ||
    candidate.operations.some((operation) => {
      const reference = transactionRpcReference({ chainId, ...operation });
      return (
        reference?.number !== referenceBlock.number ||
        reference.hash !== referenceBlock.hash
      );
    })
  )
    return;
  let session: RpcReadSession | undefined;
  const onAbort = () => safeClose(session);
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    session = await rpc.openReadSession(METHODS, { referenceBlock });
    const observed: WalletCallReceipt[] = [];
    for (const operation of candidate.operations) {
      if (signal?.aborted) return;
      if (operation.state === "signed") break;
      const first = receipt(
        await boundedRequest(
          session,
          "eth_getTransactionReceipt",
          [operation.hash],
          signal,
        ),
        operation.hash,
      );
      if (!first) return;
      if (
        !anchoredBlock(
          await boundedRequest(
            session,
            "eth_getBlockByNumber",
            [first.blockNumber, false],
            signal,
          ),
          first,
        )
      )
        return;
      const reread = receipt(
        await boundedRequest(
          session,
          "eth_getTransactionReceipt",
          [operation.hash],
          signal,
        ),
        operation.hash,
      );
      if (!reread || JSON.stringify(first) !== JSON.stringify(reread)) return;
      observed.push(reread);
    }
    return Object.freeze(observed);
  } catch {
    return;
  } finally {
    signal?.removeEventListener("abort", onAbort);
    safeClose(session);
  }
}

/** Restart-only receipt reconciliation. It never signs, prepares, or submits. */
export async function recoverWalletCallOperations(
  dependencies: WalletCallRecoveryDependencies,
): Promise<WalletCallRecoveryResult> {
  const now = dependencies.nowSeconds();
  if (!validClock(now)) throw new Error("Invalid wallet-call recovery clock");
  const persistedCandidates = await (
    dependencies.readCandidates ?? listWalletCallReconciliationCandidates
  )(dependencies.database, now);
  const target = dependencies.target;
  const candidates = target
    ? persistedCandidates.filter(
        (candidate) =>
          candidate.id === target.id &&
          sameWalletCallStatusScope(candidate.scope, target.scope),
      )
    : persistedCandidates;
  const timeoutMs = dependencies.timeoutMs ?? 15_000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30_000)
    throw new Error("Invalid wallet-call recovery timeout");
  let reconciled = 0;
  for (const candidate of candidates) {
    if (dependencies.signal?.aborted) break;
    if (
      activeScopes.has(activeScopeKey(candidate.scope)) ||
      activeBundles.has(activeKey(candidate.scope, candidate.id))
    )
      continue;
    const firstSigned = candidate.operations.findIndex(
      (operation) => operation.state === "signed",
    );
    if (
      firstSigned >= 0 &&
      candidate.operations
        .slice(firstSigned)
        .some((operation) => operation.state !== "signed")
    )
      continue;
    if (candidate.operations.length === 0 || firstSigned === 0) {
      try {
        const result = await (
          dependencies.settleOffchain ?? settleWalletCallOperation
        )(dependencies.database, {
          scope: candidate.scope,
          id: candidate.id,
          status: 400,
          nowSeconds: now,
        });
        if (result?.status === 400) reconciled += 1;
      } catch {
        // Corrupt or concurrently changed state remains pending.
      }
      continue;
    }
    const before = (
      await (dependencies.readRegistry ?? readEvmChainRegistry)(
        dependencies.database,
      )
    ).chains.find((chain) => chain.id === candidate.scope.chainId);
    if (!before || !before.enabled) continue;
    const rpc =
      dependencies.createRouter?.(before) ??
      new RpcRouter({
        chainId: before.id,
        endpoints: before.rpcEndpoints,
        readSessionTimeoutMs: timeoutMs,
      });
    if (
      rpc.getChainId() !== before.id ||
      rpc.getConfigFingerprint() !==
        computeRpcConfigFingerprint({
          chainId: before.id,
          endpoints: before.rpcEndpoints,
        })
    )
      continue;
    const deadline = new AbortController();
    const relayAbort = () => deadline.abort();
    dependencies.signal?.addEventListener("abort", relayAbort, { once: true });
    const timer = setTimeout(() => deadline.abort(), timeoutMs);
    try {
      const receipts = await observeCandidate(rpc, candidate, deadline.signal);
      const status = receipts && terminal(candidate, receipts);
      if (!status || deadline.signal.aborted) continue;
      const finalNow = dependencies.nowSeconds();
      if (!validClock(finalNow)) continue;
      const after = (
        await (dependencies.readRegistry ?? readEvmChainRegistry)(
          dependencies.database,
        )
      ).chains.find((chain) => chain.id === before.id);
      if (!after || !after.enabled || !sameConfig(before, after)) continue;
      try {
        const result = await (
          dependencies.reconcile ?? reconcileWalletCallOperation
        )(dependencies.database, {
          scope: candidate.scope,
          id: candidate.id,
          status,
          receipts,
          nowSeconds: finalNow,
        });
        if (result) reconciled += 1;
      } catch {
        // A concurrent authority/status change leaves this bundle pending for
        // the next bounded recovery pass.
      }
    } finally {
      clearTimeout(timer);
      dependencies.signal?.removeEventListener("abort", relayAbort);
      try {
        rpc.cancelPending();
      } catch {
        /* no evidence on cancellation */
      }
    }
  }
  return Object.freeze({ inspected: candidates.length, reconciled });
}
