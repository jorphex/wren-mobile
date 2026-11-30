import type { SQLiteDatabase } from "expo-sqlite";
import { Transaction } from "ethers";

import { computeRpcConfigFingerprint } from "../adapters/rpc/router";
import {
  readEvmChainRegistry,
  readEvmChainRegistryInTransaction,
} from "../adapters/sqlite/chains";
import {
  listTransactionOperations,
  readTransactionOperation,
  readTransactionOperationInTransaction,
  transactionRpcReference,
  type TransactionOperation,
} from "../adapters/sqlite/transactionOperations";
import type { EvmChainConfig } from "../domain/chain";
import { chainSigningProfile } from "../domain/chainSigningProfiles";
import {
  readReceiptBalanceChanges,
  type ReceiptBalanceChanges,
} from "../domain/rpcEvidence";
import {
  createTransactionActivity,
  parseTransactionBlockEvidence,
  parseTransactionHashObservation,
  parseTransactionReceiptEvidence,
  reconcileTransactionActivity,
  revalidateTransactionActivity,
  type TransactionActivity,
  type TransactionActivityReconciliationInput,
  type TransactionActivitySource,
  type TransactionReceiptEvidence,
} from "../domain/transactionActivity";
import type { RpcPort, RpcReadSession, RpcReferenceBlock } from "../ports/rpc";

const ACTIVITY_RPC_METHODS = Object.freeze([
  "eth_getTransactionReceipt",
  "eth_getTransactionByHash",
  "eth_getBlockByNumber",
]);
const PUBLIC_ACTIVITY_KEYS = Object.freeze([
  "activity",
  "operationConfigFingerprint",
  "observedConfigFingerprint",
  "freshness",
  "balanceChanges",
] as const);
const FINGERPRINT = /^0x[0-9a-f]{64}$/;

const activeRefreshes = new Map<string, symbol>();
const issuedLiveViews = new WeakSet<object>();

export type TransactionActivityFreshness = "durable-only" | "fresh" | "stale";

export interface PublicTransactionActivity {
  readonly activity: TransactionActivity;
  readonly operationConfigFingerprint: `0x${string}`;
  readonly observedConfigFingerprint: `0x${string}` | null;
  readonly freshness: TransactionActivityFreshness;
  readonly balanceChanges?: ReceiptBalanceChanges;
}

export interface TransactionActivityReadPorts {
  /** Must return a dedicated port which this refresh may cancel. */
  readonly createReadPort: (chain: EvmChainConfig) => RpcPort;
}

export interface RefreshTransactionActivityOptions {
  readonly previous?: PublicTransactionActivity;
  readonly signal?: AbortSignal;
  readonly nowMs?: () => number;
  readonly includeBalanceChanges?: boolean;
}

export type TransactionActivityObserverErrorCode =
  "operation-unavailable" | "refresh-active" | "cancelled" | "invalid-clock";

export class TransactionActivityObserverError extends Error {
  constructor(readonly code: TransactionActivityObserverErrorCode) {
    super(`Transaction activity observation failed: ${code}`);
    this.name = "TransactionActivityObserverError";
  }
}

interface ActivityIdentity {
  readonly operationId: string;
  readonly chainId: string;
  readonly transactionHash: string;
  readonly operationConfigFingerprint: string;
}

interface NetworkObservation {
  readonly receipt: TransactionActivityReconciliationInput["receipt"];
  readonly receiptBlock: TransactionActivityReconciliationInput["receiptBlock"];
  readonly latestBlock: TransactionActivityReconciliationInput["latestBlock"];
  readonly transaction: TransactionActivityReconciliationInput["transaction"];
  readonly balanceChanges?: ReceiptBalanceChanges;
}

function fail(code: TransactionActivityObserverErrorCode): never {
  throw new TransactionActivityObserverError(code);
}

function safeClose(session: RpcReadSession | undefined): void {
  try {
    session?.close();
  } catch {
    // Cleanup cannot change public evidence.
  }
}

function safeCancel(rpc: RpcPort | undefined): void {
  try {
    rpc?.cancelPending();
  } catch {
    // Cleanup cannot change public evidence.
  }
}

function fingerprint(chain: EvmChainConfig): `0x${string}` {
  return computeRpcConfigFingerprint({
    chainId: chain.id,
    endpoints: chain.rpcEndpoints,
  }) as `0x${string}`;
}

function durableView(
  activity: TransactionActivity,
  operationConfigFingerprint: `0x${string}`,
): PublicTransactionActivity {
  return Object.freeze({
    activity,
    operationConfigFingerprint,
    observedConfigFingerprint: null,
    freshness: "durable-only",
  });
}

function identityOf(
  activity: TransactionActivity,
  operationConfigFingerprint: string,
): ActivityIdentity {
  return {
    operationId: activity.operationId,
    chainId: activity.chainId,
    transactionHash: activity.transactionHash,
    operationConfigFingerprint,
  };
}

function registerLiveView(
  view: PublicTransactionActivity,
): PublicTransactionActivity {
  issuedLiveViews.add(view);
  return view;
}

function canonicalPrevious(
  candidate: PublicTransactionActivity | undefined,
): PublicTransactionActivity | undefined {
  if (!candidate || typeof candidate !== "object") {
    return;
  }
  if (!issuedLiveViews.has(candidate)) return;
  try {
    if (Array.isArray(candidate)) return;
    const prototype = Object.getPrototypeOf(candidate);
    const ownKeys = Reflect.ownKeys(candidate);
    if (
      (prototype !== Object.prototype && prototype !== null) ||
      ownKeys.some(
        (key) =>
          typeof key !== "string" ||
          !PUBLIC_ACTIVITY_KEYS.includes(
            key as (typeof PUBLIC_ACTIVITY_KEYS)[number],
          ),
      )
    ) {
      return;
    }
    const values = Object.create(null) as Record<string, unknown>;
    for (const key of ownKeys) {
      const descriptor = Object.getOwnPropertyDescriptor(candidate, key);
      if (!descriptor?.enumerable || !("value" in descriptor)) return;
      values[key as string] = descriptor.value;
    }
    if (
      typeof values.operationConfigFingerprint !== "string" ||
      !FINGERPRINT.test(values.operationConfigFingerprint) ||
      (values.observedConfigFingerprint !== null &&
        (typeof values.observedConfigFingerprint !== "string" ||
          !FINGERPRINT.test(values.observedConfigFingerprint))) ||
      (values.freshness !== "durable-only" &&
        values.freshness !== "fresh" &&
        values.freshness !== "stale") ||
      (values.freshness === "durable-only") !==
        (values.observedConfigFingerprint === null)
    ) {
      return;
    }
    return Object.freeze({
      activity: revalidateTransactionActivity(values.activity),
      operationConfigFingerprint:
        values.operationConfigFingerprint as `0x${string}`,
      observedConfigFingerprint: values.observedConfigFingerprint as
        `0x${string}` | null,
      freshness: values.freshness,
      ...(values.balanceChanges !== undefined && {
        balanceChanges: values.balanceChanges as ReceiptBalanceChanges,
      }),
    });
  } catch {
    return;
  }
}

function matchingPrevious(
  candidate: PublicTransactionActivity | undefined,
  activity: TransactionActivity,
  operationConfigFingerprint: string,
  observedConfigFingerprint: string,
): PublicTransactionActivity | undefined {
  const canonical = canonicalPrevious(candidate);
  if (!canonical) return;
  try {
    const expected = identityOf(activity, operationConfigFingerprint);
    const actual = identityOf(
      canonical.activity,
      canonical.operationConfigFingerprint,
    );
    if (
      actual.operationId !== expected.operationId ||
      actual.chainId !== expected.chainId ||
      actual.transactionHash !== expected.transactionHash ||
      actual.operationConfigFingerprint !==
        expected.operationConfigFingerprint ||
      canonical.activity.from !== activity.from ||
      canonical.activity.to !== activity.to ||
      canonical.activity.valueBaseUnits !== activity.valueBaseUnits ||
      canonical.activity.nonce !== activity.nonce ||
      canonical.activity.createdAt !== activity.createdAt ||
      canonical.freshness === "durable-only" ||
      canonical.observedConfigFingerprint !== observedConfigFingerprint
    ) {
      return;
    }
    return canonical;
  } catch {
    return;
  }
}

function staleOrDurable(
  activity: TransactionActivity,
  operationConfigFingerprint: `0x${string}`,
  observedConfigFingerprint: `0x${string}`,
  previous: PublicTransactionActivity | undefined,
): PublicTransactionActivity {
  const matched = matchingPrevious(
    previous,
    activity,
    operationConfigFingerprint,
    observedConfigFingerprint,
  );
  if (!matched) return durableView(activity, operationConfigFingerprint);
  const durableRanks: Readonly<Record<string, number>> = Object.freeze({
    signed: 0,
    uncertain: 1,
    submitted: 2,
  });
  const durableRank = durableRanks[activity.status];
  const priorRank = durableRanks[matched.activity.status];
  const retainedActivity =
    durableRank !== undefined &&
    priorRank !== undefined &&
    durableRank > priorRank
      ? activity
      : matched.activity;
  return registerLiveView(
    Object.freeze({
      activity: retainedActivity,
      operationConfigFingerprint,
      observedConfigFingerprint: matched.observedConfigFingerprint,
      freshness: "stale",
      ...(retainedActivity === matched.activity &&
        matched.balanceChanges && {
          balanceChanges: matched.balanceChanges,
        }),
    }),
  );
}

function activitySourceFromOperation(
  operation: TransactionOperation,
): TransactionActivitySource {
  return Object.freeze({
    operationId: operation.operationId,
    profile: operation.profile,
    chainId: operation.chainId,
    signerAddress: operation.signerAddress,
    state: operation.state,
    rawTransaction: operation.rawTransaction,
    transactionHash: operation.hash,
    createdAt: operation.createdAt,
    updatedAt: operation.updatedAt,
  });
}

function activityFromOperation(
  operation: TransactionOperation,
): TransactionActivity {
  const activity = createTransactionActivity(
    activitySourceFromOperation(operation),
  );
  if (!activity) fail("operation-unavailable");
  return activity;
}

function compareNewest(
  left: PublicTransactionActivity,
  right: PublicTransactionActivity,
): number {
  return (
    right.activity.updatedAt - left.activity.updatedAt ||
    right.activity.createdAt - left.activity.createdAt ||
    (left.activity.operationId < right.activity.operationId
      ? -1
      : left.activity.operationId > right.activity.operationId
        ? 1
        : 0)
  );
}

/** Lists only exact signed transaction rows; reviews and interruptions are not activity. */
export async function listPublicTransactionActivity(
  database: SQLiteDatabase,
): Promise<readonly PublicTransactionActivity[]> {
  const operations = await listTransactionOperations(database);
  const activity = operations.flatMap((operation) => {
    const projected = createTransactionActivity(
      activitySourceFromOperation(operation),
    );
    return projected
      ? [durableView(projected, operation.configFingerprint)]
      : [];
  });
  activity.sort(compareNewest);
  return Object.freeze(activity);
}

function assertLive(
  operationId: string,
  generation: symbol,
  signal: AbortSignal | undefined,
): void {
  if (signal?.aborted || activeRefreshes.get(operationId) !== generation) {
    fail("cancelled");
  }
}

function receiptEquals(
  left: TransactionReceiptEvidence,
  right: TransactionReceiptEvidence,
): boolean {
  return (
    left.transactionHash === right.transactionHash &&
    left.blockHash === right.blockHash &&
    left.blockNumber === right.blockNumber &&
    left.status === right.status
  );
}

async function readNetworkObservation(
  rpc: RpcPort,
  referenceBlock: RpcReferenceBlock,
  activity: TransactionActivity,
  operation: TransactionOperation,
  generation: symbol,
  signal: AbortSignal | undefined,
  includeBalanceChanges: boolean | undefined,
): Promise<NetworkObservation> {
  const { operationId } = operation;
  let session: RpcReadSession | undefined;
  const closeOnAbort = () => safeClose(session);
  signal?.addEventListener("abort", closeOnAbort, { once: true });
  try {
    session = await rpc.openReadSession(ACTIVITY_RPC_METHODS, {
      referenceBlock,
    });
    assertLive(operationId, generation, signal);

    const receiptValue = await session.request("eth_getTransactionReceipt", [
      activity.transactionHash,
    ]);
    assertLive(operationId, generation, signal);
    const receipt = parseTransactionReceiptEvidence(
      receiptValue,
      activity.transactionHash,
    );
    if (receipt === null) {
      let transaction: NetworkObservation["transaction"] = null;
      if (activity.status === "uncertain" || activity.status === "submitted") {
        const transactionValue = await session.request(
          "eth_getTransactionByHash",
          [activity.transactionHash],
        );
        assertLive(operationId, generation, signal);
        const parsedTransaction = parseTransactionHashObservation(
          transactionValue,
          activity.transactionHash,
        );
        transaction = parsedTransaction
          ? Object.freeze({
              hash: parsedTransaction.transactionHash,
              blockHash: null,
              blockNumber: null,
              transactionIndex: null,
            })
          : null;
      }
      return Object.freeze({
        receipt: null,
        receiptBlock: null,
        latestBlock: null,
        transaction,
      });
    }

    const receiptBlockValue = await session.request("eth_getBlockByNumber", [
      receipt.blockNumber,
      false,
    ]);
    assertLive(operationId, generation, signal);
    const receiptBlock = parseTransactionBlockEvidence(receiptBlockValue);

    const latestBlockValue = await session.request("eth_getBlockByNumber", [
      "latest",
      false,
    ]);
    assertLive(operationId, generation, signal);
    const latestBlock = parseTransactionBlockEvidence(latestBlockValue);

    const rereadValue = await session.request("eth_getTransactionReceipt", [
      activity.transactionHash,
    ]);
    assertLive(operationId, generation, signal);
    const reread = parseTransactionReceiptEvidence(
      rereadValue,
      activity.transactionHash,
    );
    if (reread === null || !receiptEquals(receipt, reread)) {
      throw new Error("Transaction receipt changed during observation");
    }

    let balanceChanges: ReceiptBalanceChanges | undefined;
    if (
      includeBalanceChanges &&
      reread.status === 1 &&
      receiptBlock.hash === reread.blockHash
    ) {
      const context = {
        ...activity,
        calldata: Transaction.from(operation.unsignedTransaction).data,
        nitro: chainSigningProfile(activity.chainId)?.feeModel === "nitro",
      };
      const first = readReceiptBalanceChanges(receiptValue, receipt, context);
      const second = readReceiptBalanceChanges(rereadValue, reread, context);
      if (
        first &&
        second &&
        first.nativeDelta === second.nativeDelta &&
        first.omittedTokenChanges === second.omittedTokenChanges &&
        first.zeroTokenChanges?.length === second.zeroTokenChanges?.length &&
        (first.zeroTokenChanges?.every(
          (token, index) => token === second.zeroTokenChanges?.[index],
        ) ??
          true) &&
        first.tokens.length === second.tokens.length &&
        first.tokens.every(({ token, delta }) =>
          second.tokens.some(
            (change) => change.token === token && change.delta === delta,
          ),
        )
      ) {
        balanceChanges = second;
      }
    }

    return Object.freeze({
      receipt: Object.freeze({
        transactionHash: reread.transactionHash,
        blockHash: reread.blockHash,
        blockNumber: reread.blockNumber,
        status: reread.status === 1 ? "0x1" : "0x0",
      }),
      receiptBlock: Object.freeze({
        number: receiptBlock.number,
        hash: receiptBlock.hash,
      }),
      latestBlock: Object.freeze({
        number: latestBlock.number,
        hash: latestBlock.hash,
      }),
      transaction: null,
      ...(balanceChanges && { balanceChanges }),
    });
  } finally {
    signal?.removeEventListener("abort", closeOnAbort);
    safeClose(session);
  }
}

function readObservedAt(nowMs: () => number, minimum: number): number {
  let observed: number;
  try {
    observed = nowMs();
  } catch {
    fail("invalid-clock");
  }
  if (!Number.isSafeInteger(observed) || observed <= 0) fail("invalid-clock");
  return Math.max(observed, minimum);
}

async function readFinalAuthoritySnapshot(
  database: SQLiteDatabase,
  operationId: string,
): Promise<
  Readonly<{
    operation: TransactionOperation | null;
    registry: Awaited<ReturnType<typeof readEvmChainRegistryInTransaction>>;
  }>
> {
  let snapshot:
    | Readonly<{
        operation: TransactionOperation | null;
        registry: Awaited<ReturnType<typeof readEvmChainRegistryInTransaction>>;
      }>
    | undefined;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const operation = await readTransactionOperationInTransaction(
      transaction,
      operationId,
    );
    const registry = await readEvmChainRegistryInTransaction(transaction);
    snapshot = Object.freeze({ operation, registry });
  });
  if (!snapshot) throw new Error("Unable to read final activity authority");
  return snapshot;
}

/**
 * Refreshes one public operation without mutating its outbox authority. RPC
 * evidence is released only while its exact current chain configuration holds.
 */
export async function refreshPublicTransactionActivity(
  database: SQLiteDatabase,
  operationId: string,
  ports: TransactionActivityReadPorts,
  options: RefreshTransactionActivityOptions = {},
): Promise<PublicTransactionActivity> {
  const operation = await readTransactionOperation(database, operationId);
  if (!operation) fail("operation-unavailable");
  const durableActivity = activityFromOperation(operation);
  const durable = durableView(durableActivity, operation.configFingerprint);
  if (durableActivity.status === "signed") return durable;
  const referenceBlock = transactionRpcReference(operation);
  if (!referenceBlock) return durable;
  if (activeRefreshes.has(operation.operationId)) fail("refresh-active");
  const generation = Symbol(operation.operationId);
  activeRefreshes.set(operation.operationId, generation);

  let rpc: RpcPort | undefined;
  let unbind: () => void = () => undefined;
  try {
    assertLive(operation.operationId, generation, options.signal);
    const registry = await readEvmChainRegistry(database);
    assertLive(operation.operationId, generation, options.signal);
    const chain = registry.chains.find(
      (candidate) => candidate.id === operation.chainId,
    );
    if (!chain?.enabled) return durable;
    const observedConfigFingerprint = fingerprint(chain);

    let portProvenanceMismatch = false;
    let observation: NetworkObservation | undefined;
    let observationFailed = false;
    try {
      rpc = ports.createReadPort(chain);
      if (
        rpc.getChainId() !== chain.id ||
        rpc.getConfigFingerprint() !== observedConfigFingerprint
      ) {
        portProvenanceMismatch = true;
      }
    } catch {
      assertLive(operation.operationId, generation, options.signal);
      observationFailed = true;
    }
    if (rpc && !portProvenanceMismatch && !observationFailed) {
      const cancel = () => {
        safeCancel(rpc);
      };
      options.signal?.addEventListener("abort", cancel, { once: true });
      unbind = () => options.signal?.removeEventListener("abort", cancel);
      assertLive(operation.operationId, generation, options.signal);
      try {
        observation = await readNetworkObservation(
          rpc,
          referenceBlock,
          durableActivity,
          operation,
          generation,
          options.signal,
          options.includeBalanceChanges,
        );
        assertLive(operation.operationId, generation, options.signal);
      } catch {
        assertLive(operation.operationId, generation, options.signal);
        observationFailed = true;
      }
    }

    const finalSnapshot = await readFinalAuthoritySnapshot(
      database,
      operation.operationId,
    );
    assertLive(operation.operationId, generation, options.signal);
    const latestOperation = finalSnapshot.operation;
    if (!latestOperation) fail("operation-unavailable");
    const latestActivity = activityFromOperation(latestOperation);
    if (
      latestActivity.chainId !== durableActivity.chainId ||
      latestActivity.transactionHash !== durableActivity.transactionHash
    ) {
      fail("operation-unavailable");
    }

    const currentChain = finalSnapshot.registry.chains.find(
      (candidate) => candidate.id === latestActivity.chainId,
    );
    if (
      !currentChain?.enabled ||
      fingerprint(currentChain) !== observedConfigFingerprint ||
      portProvenanceMismatch
    ) {
      return durableView(latestActivity, latestOperation.configFingerprint);
    }

    if (observationFailed || !observation) {
      return staleOrDurable(
        latestActivity,
        latestOperation.configFingerprint,
        observedConfigFingerprint,
        options.previous,
      );
    }

    const previous = matchingPrevious(
      options.previous,
      latestActivity,
      latestOperation.configFingerprint,
      observedConfigFingerprint,
    );
    const current = previous?.activity ?? latestActivity;
    const { balanceChanges, ...lifecycle } = observation;
    const reconciled = reconcileTransactionActivity(current, {
      ...lifecycle,
      observedAt: readObservedAt(options.nowMs ?? Date.now, current.updatedAt),
    });
    assertLive(operation.operationId, generation, options.signal);
    return registerLiveView(
      Object.freeze({
        activity: reconciled,
        operationConfigFingerprint: latestOperation.configFingerprint,
        observedConfigFingerprint,
        freshness: "fresh",
        ...(reconciled.status === "confirmed" &&
          balanceChanges && { balanceChanges }),
      }),
    );
  } finally {
    unbind();
    safeCancel(rpc);
    if (activeRefreshes.get(operation.operationId) === generation) {
      activeRefreshes.delete(operation.operationId);
    }
  }
}
