import type { SQLiteDatabase } from "expo-sqlite";
import { Transaction } from "ethers";
import {
  namedActivityCall,
  type OnchainAction,
} from "../domain/onchainActivity";

import { computeRpcConfigFingerprint, RpcRouter } from "../adapters/rpc/router";
import {
  readTransactionOperation,
  revalidateTransactionOperation,
  type TransactionOperation,
} from "../adapters/sqlite/transactionOperations";
import type { EvmChainConfig, EvmNativeCurrency } from "../domain/chain";
import type { ReceiptBalanceChanges } from "../domain/rpcEvidence";
import {
  inspectTransactionOperation,
  type TransactionInspectorLocalFacts,
} from "../domain/transactionInspector";
import {
  createTransactionActivity,
  revalidateTransactionActivity,
  type TransactionActivity,
  type TransactionActivitySource,
} from "../domain/transactionActivity";
import type { RpcPort } from "../ports/rpc";
import { readChainRegistry, type ChainRegistrySnapshot } from "./chainRegistry";
import {
  refreshPublicTransactionActivity,
  type PublicTransactionActivity,
} from "./transactionActivity";
import {
  ACTIVITY_IN_FLIGHT_REFRESH_INTERVAL_MS,
  ACTIVITY_MONITORING_WINDOW_MS,
  ACTIVITY_REFRESH_INTERVAL_MS,
} from "./activityTimeline";
import {
  subscribeToWalletConnectSubmissionProgress,
  walletConnectSubmissionInProgress,
} from "./walletConnectSubmissionProgress";

const OPERATION_ID = /^txop:[0-9a-f]{32}$/;
const EMPTY_DETAIL = null;
const issuedDetailViews = new WeakMap<object, symbol>();

export type ActivityDetailPhase =
  "loading" | "ready" | "stale" | "missing" | "error" | "private";

export interface ActivityDetailReceipt {
  readonly blockHash: `0x${string}`;
  readonly blockNumber: `0x${string}`;
  readonly status: 0 | 1;
  readonly confirmations: bigint;
}

export type ActivityDetailChainAvailability =
  "enabled" | "disabled" | "not-configured" | "unavailable";

/** Public detail combines local transaction facts with separately labeled RPC evidence. */
export interface ActivityDetail {
  readonly local: TransactionInspectorLocalFacts;
  readonly action?: OnchainAction;
  readonly chain: Readonly<{
    readonly id: `eip155:${string}`;
    readonly name: string;
    readonly nativeCurrency: EvmNativeCurrency | null;
    readonly explorer: string | null;
    /** Exact local availability; non-enabled values never permit RPC evidence. */
    readonly availability: ActivityDetailChainAvailability;
  }>;
  readonly status:
    | "interrupted"
    | "signed"
    | "submitting"
    | "uncertain"
    | "submitted"
    | "confirmed"
    | "failed"
    | "reorged"
    | "monitoring-stopped";
  readonly freshness: "local" | "durable-only" | "fresh" | "stale";
  readonly receipt: ActivityDetailReceipt | null;
  readonly balanceChanges?: ReceiptBalanceChanges;
}

export type ActivityDetailSnapshot =
  | Readonly<{
      readonly phase: "ready" | "stale";
      readonly detail: ActivityDetail;
      readonly refreshedAtMs: number;
    }>
  | Readonly<{
      readonly phase: "loading" | "missing" | "error" | "private";
      readonly detail: null;
      readonly refreshedAtMs: null;
    }>;

export interface ActivityDetailReadDependencies {
  readonly readOperation: (
    database: SQLiteDatabase,
    operationId: string,
  ) => Promise<TransactionOperation | null>;
  readonly readRegistry: (
    database: SQLiteDatabase,
  ) => Promise<ChainRegistrySnapshot>;
  readonly refreshActivity: typeof refreshPublicTransactionActivity;
  readonly createReadPort: (chain: EvmChainConfig) => RpcPort;
  readonly nowMs: () => number;
}

export interface ReadActivityDetailOptions {
  readonly signal?: AbortSignal;
  readonly dependencies?: Partial<ActivityDetailReadDependencies>;
}

export class ActivityDetailInterruptedError extends Error {
  constructor() {
    super("Activity detail refresh was interrupted");
    this.name = "ActivityDetailInterruptedError";
  }
}

export const PRIVATE_ACTIVITY_DETAIL_SNAPSHOT: ActivityDetailSnapshot =
  Object.freeze({
    phase: "private",
    detail: EMPTY_DETAIL,
    refreshedAtMs: null,
  });
export const LOADING_ACTIVITY_DETAIL_SNAPSHOT: ActivityDetailSnapshot =
  Object.freeze({
    phase: "loading",
    detail: EMPTY_DETAIL,
    refreshedAtMs: null,
  });
export const MISSING_ACTIVITY_DETAIL_SNAPSHOT: ActivityDetailSnapshot =
  Object.freeze({
    phase: "missing",
    detail: EMPTY_DETAIL,
    refreshedAtMs: null,
  });

const DEFAULT_DEPENDENCIES: ActivityDetailReadDependencies = Object.freeze({
  readOperation: readTransactionOperation,
  readRegistry: readChainRegistry,
  refreshActivity: refreshPublicTransactionActivity,
  createReadPort: (chain: EvmChainConfig) =>
    new RpcRouter({ chainId: chain.id, endpoints: chain.rpcEndpoints }),
  nowMs: Date.now,
});

interface DetailCycle {
  readonly snapshot: ActivityDetailSnapshot;
  readonly retained: PublicTransactionActivity | undefined;
}

function dependencies(
  overrides: Partial<ActivityDetailReadDependencies> | undefined,
): ActivityDetailReadDependencies {
  return Object.freeze({ ...DEFAULT_DEPENDENCIES, ...overrides });
}

function assertActive(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new ActivityDetailInterruptedError();
}

function now(dependency: () => number): number {
  let value: number;
  try {
    value = dependency();
  } catch {
    throw new Error("Activity detail clock is unavailable");
  }
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error("Activity detail clock is invalid");
  }
  return value;
}

function source(operation: TransactionOperation): TransactionActivitySource {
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

function inspectorSource(operation: TransactionOperation) {
  return Object.freeze({
    operationId: operation.operationId,
    profile: operation.profile,
    chainId: operation.chainId,
    signerAddress: operation.signerAddress,
    unsignedTransaction: operation.unsignedTransaction,
    state: operation.state,
    rawTransaction: operation.rawTransaction,
    hash: operation.hash,
    createdAt: operation.createdAt,
    updatedAt: operation.updatedAt,
  });
}

function activityFor(operation: TransactionOperation): TransactionActivity {
  const activity = createTransactionActivity(source(operation));
  if (!activity) throw new Error("Signed activity was unavailable");
  return activity;
}

function fingerprint(chain: EvmChainConfig): `0x${string}` {
  return computeRpcConfigFingerprint({
    chainId: chain.id,
    endpoints: chain.rpcEndpoints,
  }) as `0x${string}`;
}

function receiptFor(
  activity: TransactionActivity,
): ActivityDetailReceipt | null {
  if (!activity.receipt || activity.confirmations === null) return null;
  return Object.freeze({
    blockHash: activity.receipt.blockHash,
    blockNumber: activity.receipt.blockNumber,
    status: activity.receipt.status,
    confirmations: activity.confirmations,
  });
}

function detail(
  operation: TransactionOperation,
  chain: EvmChainConfig | null,
  chainAvailability: ActivityDetailChainAvailability,
  local: TransactionInspectorLocalFacts,
  status: ActivityDetail["status"],
  freshness: ActivityDetail["freshness"],
  activity: TransactionActivity | null,
  balanceChanges?: ReceiptBalanceChanges,
): ActivityDetail {
  const action =
    local.kind === "contract-call"
      ? namedActivityCall(
          operation.chainId,
          local.to,
          Transaction.from(operation.unsignedTransaction).data,
          local.nativeValueBaseUnits,
        )
      : undefined;
  return Object.freeze({
    local,
    ...(action && { action }),
    chain: Object.freeze({
      id: operation.chainId,
      name: chain?.name ?? operation.chainId,
      nativeCurrency: chain?.nativeCurrency ?? null,
      explorer: chain?.explorer ?? null,
      availability: chainAvailability,
    }),
    status,
    freshness,
    receipt: activity ? receiptFor(activity) : null,
    ...(status === "confirmed" && balanceChanges && { balanceChanges }),
  });
}

function snapshot(
  phase: Extract<ActivityDetailPhase, "ready" | "stale">,
  detailValue: ActivityDetail,
  refreshedAtMs: number,
): ActivityDetailSnapshot {
  return Object.freeze({ phase, detail: detailValue, refreshedAtMs });
}

function matchingPrevious(
  candidate: PublicTransactionActivity | undefined,
  capability: symbol | undefined,
  operation: TransactionOperation,
  chain: EvmChainConfig,
): PublicTransactionActivity | undefined {
  if (
    !candidate ||
    !capability ||
    issuedDetailViews.get(candidate) !== capability ||
    candidate.freshness === "durable-only"
  ) {
    return;
  }
  try {
    const activity = revalidateTransactionActivity(candidate.activity);
    if (
      candidate.operationConfigFingerprint !== operation.configFingerprint ||
      candidate.observedConfigFingerprint !== fingerprint(chain) ||
      activity.operationId !== operation.operationId ||
      activity.chainId !== operation.chainId ||
      activity.transactionHash !== operation.hash ||
      activity.from !== operation.signerAddress ||
      activity.createdAt !== operation.createdAt
    ) {
      return;
    }
    // Preserve the observer-issued wrapper itself: the transaction-activity
    // reader uses its identity as the capability for stale receipt retention.
    return candidate;
  } catch {
    return;
  }
}

function isFinal(status: TransactionActivity["status"]): boolean {
  return status === "confirmed" || status === "failed";
}

function monitoringStopped(
  operation: TransactionOperation,
  readAt: number,
): boolean {
  return readAt >= operation.createdAt + ACTIVITY_MONITORING_WINDOW_MS;
}

interface CurrentDetailAuthority {
  readonly operation: TransactionOperation;
  readonly chain: EvmChainConfig | null;
  readonly chainAvailability: ActivityDetailChainAvailability;
  readonly local: TransactionInspectorLocalFacts;
  readonly durable: TransactionActivity | null;
}

/**
 * Re-reads the only local authority used by the screen. A missing/deleted
 * network configuration is not a missing operation: it deliberately leaves a
 * local-only historical detail instead of attempting RPC or retaining receipt
 * evidence from an old configuration.
 */
async function readCurrentAuthority(
  database: SQLiteDatabase,
  operationId: string,
  deps: ActivityDetailReadDependencies,
  signal: AbortSignal | undefined,
): Promise<CurrentDetailAuthority | null> {
  const operationCandidate = await deps.readOperation(database, operationId);
  assertActive(signal);
  if (!operationCandidate) return null;
  const operation = revalidateTransactionOperation(operationCandidate);
  if (operation.state === "reviewing") return null;
  const local = inspectTransactionOperation(inspectorSource(operation));

  let registry: ChainRegistrySnapshot | undefined;
  let chainAvailability: ActivityDetailChainAvailability = "unavailable";
  try {
    registry = await deps.readRegistry(database);
    chainAvailability = "not-configured";
  } catch {
    // Local facts remain authoritative when public configuration cannot be read.
  }
  assertActive(signal);
  const chain =
    registry?.chains.find((candidate) => candidate.id === operation.chainId) ??
    null;
  if (chain) chainAvailability = chain.enabled ? "enabled" : "disabled";
  return Object.freeze({
    operation,
    chain,
    chainAvailability,
    local,
    durable: operation.state === "interrupted" ? null : activityFor(operation),
  });
}

function localOnlyCycle(
  authority: CurrentDetailAuthority,
  readAt: number,
): DetailCycle {
  const status = authority.durable?.status ?? "interrupted";
  const submitting =
    (status === "signed" || status === "uncertain") &&
    walletConnectSubmissionInProgress(authority.operation.operationId);
  return Object.freeze({
    snapshot: snapshot(
      "ready",
      detail(
        authority.operation,
        authority.chain,
        authority.chainAvailability,
        authority.local,
        submitting ? "submitting" : status,
        authority.durable ? "durable-only" : "local",
        authority.durable,
      ),
      readAt,
    ),
    retained: undefined,
  });
}

/** Publishes durable local facts before any configured-RPC refresh can delay the route. */
async function readLocalSnapshot(
  database: SQLiteDatabase,
  operationId: string,
  options: ReadActivityDetailOptions,
): Promise<ActivityDetailSnapshot> {
  if (!OPERATION_ID.test(operationId)) return MISSING_ACTIVITY_DETAIL_SNAPSHOT;
  const deps = dependencies(options.dependencies);
  assertActive(options.signal);
  const readAt = now(deps.nowMs);
  const current = await readCurrentAuthority(
    database,
    operationId,
    deps,
    options.signal,
  );
  if (!current) return MISSING_ACTIVITY_DETAIL_SNAPSHOT;
  return localOnlyCycle(current, readAt).snapshot;
}

async function readCycle(
  database: SQLiteDatabase,
  operationId: string,
  options: ReadActivityDetailOptions,
  prior?: PublicTransactionActivity,
  capability?: symbol,
): Promise<DetailCycle> {
  if (!OPERATION_ID.test(operationId)) {
    return Object.freeze({
      snapshot: MISSING_ACTIVITY_DETAIL_SNAPSHOT,
      retained: undefined,
    });
  }
  const deps = dependencies(options.dependencies);
  assertActive(options.signal);
  const readAt = now(deps.nowMs);
  const current = await readCurrentAuthority(
    database,
    operationId,
    deps,
    options.signal,
  );
  if (!current) {
    return Object.freeze({
      snapshot: MISSING_ACTIVITY_DETAIL_SNAPSHOT,
      retained: undefined,
    });
  }
  const { operation, chain, local, durable } = current;
  if (operation.state === "interrupted") {
    return localOnlyCycle(current, readAt);
  }

  if (!durable) throw new Error("Signed activity was unavailable");
  if (
    walletConnectSubmissionInProgress(operationId) ||
    durable.status === "signed" ||
    !chain?.enabled
  ) {
    return localOnlyCycle(current, readAt);
  }

  const previous = matchingPrevious(prior, capability, operation, chain);
  if (
    monitoringStopped(operation, readAt) &&
    !(previous && isFinal(previous.activity.status))
  ) {
    return Object.freeze({
      snapshot: snapshot(
        "ready",
        detail(
          operation,
          chain,
          current.chainAvailability,
          local,
          "monitoring-stopped",
          "durable-only",
          durable,
        ),
        readAt,
      ),
      retained: undefined,
    });
  }
  try {
    const refreshed = await deps.refreshActivity(
      database,
      operation.operationId,
      Object.freeze({ createReadPort: deps.createReadPort }),
      {
        ...(previous ? { previous } : {}),
        ...(options.signal ? { signal: options.signal } : {}),
        nowMs: deps.nowMs,
        includeBalanceChanges: true,
      },
    );
    assertActive(options.signal);
    const activity = revalidateTransactionActivity(refreshed.activity);
    if (
      activity.operationId !== operation.operationId ||
      activity.chainId !== operation.chainId ||
      activity.transactionHash !== operation.hash
    ) {
      throw new Error("Activity identity changed during detail read");
    }
    const finalAuthority = await readCurrentAuthority(
      database,
      operation.operationId,
      deps,
      options.signal,
    );
    if (!finalAuthority) {
      throw new Error("Activity operation disappeared during detail read");
    }
    const finalOperation = finalAuthority.operation;
    const finalChain = finalAuthority.chain;
    if (
      !finalChain ||
      !finalChain.enabled ||
      finalOperation.operationId !== operation.operationId ||
      finalOperation.chainId !== operation.chainId ||
      finalOperation.hash !== operation.hash ||
      refreshed.operationConfigFingerprint !==
        finalOperation.configFingerprint ||
      ((refreshed.freshness === "fresh" || refreshed.freshness === "stale") &&
        refreshed.observedConfigFingerprint !== fingerprint(finalChain))
    ) {
      throw new Error("Activity authority changed during detail read");
    }
    const freshness = refreshed.freshness;
    if (freshness !== "durable-only" && capability) {
      issuedDetailViews.set(refreshed, capability);
    }
    return Object.freeze({
      snapshot: snapshot(
        freshness === "stale" ? "stale" : "ready",
        detail(
          finalOperation,
          finalChain,
          finalAuthority.chainAvailability,
          finalAuthority.local,
          activity.status,
          freshness,
          activity,
          refreshed.balanceChanges,
        ),
        readAt,
      ),
      retained: refreshed.freshness === "durable-only" ? undefined : refreshed,
    });
  } catch {
    assertActive(options.signal);
    const fallback = await readCurrentAuthority(
      database,
      operation.operationId,
      deps,
      options.signal,
    );
    if (!fallback) {
      return Object.freeze({
        snapshot: MISSING_ACTIVITY_DETAIL_SNAPSHOT,
        retained: undefined,
      });
    }
    const retained = fallback.chain?.enabled
      ? matchingPrevious(prior, capability, fallback.operation, fallback.chain)
      : undefined;
    if (retained) {
      return Object.freeze({
        snapshot: snapshot(
          "stale",
          detail(
            fallback.operation,
            fallback.chain,
            fallback.chainAvailability,
            fallback.local,
            retained.activity.status,
            "stale",
            retained.activity,
          ),
          readAt,
        ),
        retained,
      });
    }
    return localOnlyCycle(fallback, readAt);
  }
}

/** Reads one exact operation. The route value is identity only, never display data. */
export async function readActivityDetail(
  database: SQLiteDatabase,
  operationId: string,
  options: ReadActivityDetailOptions = {},
): Promise<ActivityDetailSnapshot> {
  return (await readCycle(database, operationId, options)).snapshot;
}

export interface ActivityDetailObserver {
  start(): void;
  refresh(): Promise<void>;
  stop(): void;
}

export interface CreateActivityDetailObserverOptions {
  readonly database: SQLiteDatabase;
  readonly operationId: string;
  readonly publish: (snapshot: ActivityDetailSnapshot) => void;
  readonly dependencies?: Partial<ActivityDetailReadDependencies>;
  /** Post-settle configured-RPC polling interval while focused. */
  readonly intervalMs?: number;
}

/** A focused screen owns the sole retained public observation and its cancellation. */
export function createActivityDetailObserver(
  options: CreateActivityDetailObserverOptions,
): ActivityDetailObserver {
  const intervalMs = options.intervalMs ?? ACTIVITY_REFRESH_INTERVAL_MS;
  if (
    !Number.isSafeInteger(intervalMs) ||
    intervalMs < 1_000 ||
    intervalMs > 60_000
  ) {
    throw new Error("Invalid activity detail refresh interval");
  }
  let active = false;
  let generation = 0;
  let controller: AbortController | undefined;
  let running: Promise<void> | undefined;
  let previous: PublicTransactionActivity | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let nextIntervalMs = intervalMs;
  let localPublished = false;
  let unsubscribeSubmission: (() => void) | undefined;
  const capability = Symbol("activity-detail-observation");

  const clearTimer = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };

  const schedule = (expectedGeneration: number) => {
    clearTimer();
    if (!active || generation !== expectedGeneration) return;
    timer = setTimeout(() => void refresh(), nextIntervalMs);
  };

  const refresh = (): Promise<void> => {
    if (!active) return Promise.resolve();
    if (running) return running;
    clearTimer();
    const expectedGeneration = generation;
    const nextController = new AbortController();
    controller = nextController;
    const readOptions = {
      signal: nextController.signal,
      ...(options.dependencies ? { dependencies: options.dependencies } : {}),
    };
    const cycle = (async () => {
      if (!localPublished) {
        const local = await readLocalSnapshot(
          options.database,
          options.operationId,
          readOptions,
        );
        if (
          active &&
          generation === expectedGeneration &&
          !nextController.signal.aborted
        ) {
          localPublished = true;
          options.publish(local);
        }
      }
      return readCycle(
        options.database,
        options.operationId,
        readOptions,
        previous,
        capability,
      );
    })()
      .then((result) => {
        if (
          active &&
          generation === expectedGeneration &&
          !nextController.signal.aborted
        ) {
          previous = result.retained;
          const status = result.snapshot.detail?.status;
          nextIntervalMs =
            status === "signed" ||
            status === "submitting" ||
            status === "uncertain" ||
            status === "submitted" ||
            status === "reorged"
              ? Math.min(intervalMs, ACTIVITY_IN_FLIGHT_REFRESH_INTERVAL_MS)
              : intervalMs;
          options.publish(result.snapshot);
        }
      })
      .catch((error: unknown) => {
        if (
          active &&
          generation === expectedGeneration &&
          !(error instanceof ActivityDetailInterruptedError)
        ) {
          previous = undefined;
          options.publish(
            Object.freeze({
              phase: "error",
              detail: EMPTY_DETAIL,
              refreshedAtMs: null,
            }),
          );
        }
      })
      .finally(() => {
        if (controller === nextController) controller = undefined;
        if (running === cycle) running = undefined;
        // A stop/start can occur while the cancelled request is still
        // settling. `start()` then observes `running` and cannot launch the
        // new generation itself, so resume it here instead of stranding the
        // focused detail screen without a poll or timer.
        if (active && generation !== expectedGeneration) void refresh();
        else schedule(expectedGeneration);
      });
    running = cycle;
    return cycle;
  };

  return Object.freeze({
    start() {
      if (active) return;
      active = true;
      generation += 1;
      unsubscribeSubmission = subscribeToWalletConnectSubmissionProgress(
        (operationId) => {
          if (operationId !== options.operationId) return;
          // Keep the progress view until a new local read replaces it.
          generation += 1;
          controller?.abort();
          localPublished = false;
          void refresh();
        },
      );
      options.publish(LOADING_ACTIVITY_DETAIL_SNAPSHOT);
      void refresh();
    },
    refresh,
    stop() {
      active = false;
      generation += 1;
      unsubscribeSubmission?.();
      unsubscribeSubmission = undefined;
      clearTimer();
      controller?.abort();
      controller = undefined;
      previous = undefined;
      localPublished = false;
      nextIntervalMs = intervalMs;
      options.publish(PRIVATE_ACTIVITY_DETAIL_SNAPSHOT);
    },
  });
}
