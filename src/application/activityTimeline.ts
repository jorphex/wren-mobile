import type { SQLiteDatabase } from "expo-sqlite";
import { Transaction } from "ethers";

import { RpcRouter } from "../adapters/rpc/router";
import {
  listTransactionOperations,
  type TransactionOperation,
} from "../adapters/sqlite/transactionOperations";
import type { EvmChainConfig } from "../domain/chain";
import {
  createTransactionActivity,
  type TransactionActivity,
  type TransactionActivitySource,
} from "../domain/transactionActivity";
import { decodeErc20TransferCalldata } from "../domain/erc20TransferPreflight";
import type { RpcPort } from "../ports/rpc";
import {
  refreshPublicTransactionActivity,
  type PublicTransactionActivity,
  type TransactionActivityReadPorts,
} from "./transactionActivity";

export const ACTIVITY_MONITORING_WINDOW_MS = 30 * 24 * 60 * 60 * 1_000;
export const ACTIVITY_REFRESH_INTERVAL_MS = 15_000;
export const MAX_ACTIVITY_TIMELINE_ENTRIES = 250;
export const MAX_ACTIVITY_REFRESH_ENTRIES = 24;
export const MAX_ACTIVITY_REFRESH_CONCURRENCY = 3;

export type ActivityTimelineStatus =
  TransactionActivity["status"] | "interrupted" | "monitoring-stopped";

export type ActivityTimelineFreshness =
  PublicTransactionActivity["freshness"] | "local";

interface ActivityTimelineEntryBase {
  readonly operationId: `txop:${string}`;
  readonly chainId: `eip155:${string}`;
  readonly from: string;
  readonly nonce: bigint;
  readonly transactionHash: `0x${string}` | null;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly recordedSubmissionAt: number | null;
  readonly status: ActivityTimelineStatus;
  readonly confirmations: bigint | null;
  readonly networkSubmission: "none" | "uncertain" | "recorded";
  readonly freshness: ActivityTimelineFreshness;
  readonly reorged: boolean;
}

export interface NativeTransferActivityTimelineEntry extends ActivityTimelineEntryBase {
  readonly kind: "native-transfer";
  /** Native-asset recipient, never an ERC-20 contract address. */
  readonly to: string;
  /** Native-asset amount, never an ERC-20 base-unit amount. */
  readonly valueBaseUnits: bigint;
}

export interface ContractCallActivityTimelineEntry extends ActivityTimelineEntryBase {
  readonly kind: "contract-call";
  readonly to: string;
  readonly valueBaseUnits: bigint;
}

/** Fixed-catalog workflow association is retained elsewhere; timeline is honest but generic. */
export interface EarnWorkflowActivityTimelineEntry extends ActivityTimelineEntryBase {
  readonly kind: "earn-workflow-step";
  readonly to: string;
  readonly valueBaseUnits: bigint;
}

export interface Erc20TransferActivityTimelineEntry extends ActivityTimelineEntryBase {
  readonly kind: "erc20-transfer";
  /** Immutable facts decoded from the admitted canonical transfer calldata. */
  readonly token: Readonly<{
    readonly contractAddress: string;
    readonly recipient: string;
    readonly amountBaseUnits: bigint;
  }>;
}

export interface Eip7702RevocationActivityTimelineEntry extends ActivityTimelineEntryBase {
  readonly kind: "eip7702-revocation";
  readonly authority: string;
}

/**
 * Token rows deliberately omit generic `to` and `valueBaseUnits`: their
 * transaction destination is a token contract and their native value is zero.
 */
export type ActivityTimelineEntry =
  | NativeTransferActivityTimelineEntry
  | EarnWorkflowActivityTimelineEntry
  | ContractCallActivityTimelineEntry
  | Erc20TransferActivityTimelineEntry
  | Eip7702RevocationActivityTimelineEntry;

export type ActivityTimelinePhase =
  "loading" | "ready" | "stale" | "error" | "private";

export interface ActivityTimelineSnapshot {
  readonly phase: ActivityTimelinePhase;
  readonly entries: readonly ActivityTimelineEntry[];
  readonly refreshedAtMs: number | null;
  readonly truncated: boolean;
}

export interface ActivityTimelineReadDependencies {
  readonly listOperations: (
    database: SQLiteDatabase,
  ) => Promise<readonly TransactionOperation[]>;
  readonly refreshActivity: typeof refreshPublicTransactionActivity;
  readonly createReadPort: (chain: EvmChainConfig) => RpcPort;
  readonly nowMs: () => number;
}

export interface ReadActivityTimelineOptions {
  readonly signal?: AbortSignal;
  readonly previous?: ReadonlyMap<string, PublicTransactionActivity>;
  readonly dependencies?: Partial<ActivityTimelineReadDependencies>;
}

export class ActivityTimelineInterruptedError extends Error {
  constructor() {
    super("Activity timeline refresh was interrupted");
    this.name = "ActivityTimelineInterruptedError";
  }
}

interface ActivityTimelineReadResult {
  readonly snapshot: ActivityTimelineSnapshot;
  readonly liveViews: ReadonlyMap<string, PublicTransactionActivity>;
  /** Opaque locally validated operation rows that produced this publication. */
  readonly operations: readonly TransactionOperation[];
}

const EMPTY_ENTRIES = Object.freeze([]) as readonly ActivityTimelineEntry[];
const issuedTimelineViews = new WeakSet<object>();

export const PRIVATE_ACTIVITY_TIMELINE_SNAPSHOT: ActivityTimelineSnapshot =
  Object.freeze({
    phase: "private",
    entries: EMPTY_ENTRIES,
    refreshedAtMs: null,
    truncated: false,
  });

export const LOADING_ACTIVITY_TIMELINE_SNAPSHOT: ActivityTimelineSnapshot =
  Object.freeze({
    phase: "loading",
    entries: EMPTY_ENTRIES,
    refreshedAtMs: null,
    truncated: false,
  });

const DEFAULT_DEPENDENCIES: ActivityTimelineReadDependencies = Object.freeze({
  listOperations: listTransactionOperations,
  refreshActivity: refreshPublicTransactionActivity,
  createReadPort: (chain: EvmChainConfig) =>
    new RpcRouter({ chainId: chain.id, endpoints: chain.rpcEndpoints }),
  nowMs: Date.now,
});

function dependencies(
  overrides: Partial<ActivityTimelineReadDependencies> | undefined,
): ActivityTimelineReadDependencies {
  return Object.freeze({ ...DEFAULT_DEPENDENCIES, ...overrides });
}

function assertActive(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new ActivityTimelineInterruptedError();
}

function safeNow(nowMs: () => number): number {
  let value: number;
  try {
    value = nowMs();
  } catch {
    throw new Error("Activity timeline clock is unavailable");
  }
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error("Activity timeline clock is invalid");
  }
  return value;
}

function activitySource(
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

function durableView(
  operation: TransactionOperation,
  activity: TransactionActivity,
): PublicTransactionActivity {
  return Object.freeze({
    activity,
    operationConfigFingerprint: operation.configFingerprint,
    observedConfigFingerprint: null,
    freshness: "durable-only",
  });
}

function rememberView(
  view: PublicTransactionActivity,
): PublicTransactionActivity {
  issuedTimelineViews.add(view);
  return view;
}

function matchingPrevious(
  candidate: PublicTransactionActivity | undefined,
  operation: TransactionOperation,
  activity: TransactionActivity,
): PublicTransactionActivity | undefined {
  if (!candidate || !issuedTimelineViews.has(candidate)) return;
  try {
    if (
      candidate.operationConfigFingerprint !== operation.configFingerprint ||
      candidate.activity.operationId !== activity.operationId ||
      candidate.activity.chainId !== activity.chainId ||
      candidate.activity.transactionHash !== activity.transactionHash ||
      candidate.activity.from !== activity.from ||
      candidate.activity.to !== activity.to ||
      candidate.activity.valueBaseUnits !== activity.valueBaseUnits ||
      candidate.activity.nonce !== activity.nonce ||
      candidate.activity.createdAt !== activity.createdAt
    ) {
      return;
    }
    return candidate;
  } catch {
    return;
  }
}

function interruptedEntry(
  operation: TransactionOperation,
): ActivityTimelineEntry {
  const transaction = Transaction.from(operation.unsignedTransaction);
  if (
    transaction.type !== 2 ||
    transaction.signature !== null ||
    transaction.to === null ||
    !Number.isSafeInteger(transaction.nonce) ||
    transaction.nonce < 0 ||
    transaction.chainId.toString() !== operation.chainId.slice(7)
  ) {
    throw new Error("Interrupted activity no longer matches its local review");
  }
  const base: ActivityTimelineEntryBase = {
    operationId: operation.operationId,
    chainId: operation.chainId,
    from: operation.signerAddress,
    nonce: BigInt(transaction.nonce),
    transactionHash: null,
    createdAt: operation.createdAt,
    updatedAt: operation.updatedAt,
    recordedSubmissionAt: null,
    status: "interrupted",
    confirmations: null,
    networkSubmission: "none",
    freshness: "local",
    reorged: false,
  };
  if (operation.profile === "erc20-transfer-type2-v1") {
    return Object.freeze({
      ...base,
      kind: "erc20-transfer",
      token: unsignedErc20Facts(operation, transaction),
    });
  }
  if (operation.profile === "eip7702-self-revocation-type4-v1") {
    return Object.freeze({
      ...base,
      kind: "eip7702-revocation",
      authority: operation.signerAddress,
    });
  }
  return Object.freeze({
    ...base,
    kind:
      operation.profile === "native-transfer-type2-v1"
        ? "native-transfer"
        : "contract-call",
    to: transaction.to,
    valueBaseUnits: transaction.value,
  });
}

function decodedErc20Facts(
  transaction: Transaction,
): Erc20TransferActivityTimelineEntry["token"] {
  if (
    transaction.type !== 2 ||
    transaction.to === null ||
    transaction.value !== 0n
  ) {
    throw new Error("ERC-20 activity no longer matches its local review");
  }
  const transfer = decodeErc20TransferCalldata(transaction.data);
  return Object.freeze({
    contractAddress: transaction.to,
    recipient: transfer.recipient,
    amountBaseUnits: transfer.amount,
  });
}

function unsignedErc20Facts(
  operation: TransactionOperation,
  transaction: Transaction,
): Erc20TransferActivityTimelineEntry["token"] {
  if (operation.profile !== "erc20-transfer-type2-v1") {
    throw new Error("ERC-20 activity no longer matches its local review");
  }
  return decodedErc20Facts(transaction);
}

function signedErc20Facts(
  operation: TransactionOperation,
  activity: TransactionActivity,
): Erc20TransferActivityTimelineEntry["token"] {
  if (
    operation.profile !== "erc20-transfer-type2-v1" ||
    !operation.rawTransaction
  ) {
    throw new Error(
      "ERC-20 signed activity no longer matches its local review",
    );
  }
  const transaction = Transaction.from(operation.rawTransaction);
  if (
    transaction.signature === null ||
    transaction.unsignedSerialized !== operation.unsignedTransaction ||
    activity.kind !== "erc20-transfer" ||
    activity.operationId !== operation.operationId ||
    activity.chainId !== operation.chainId ||
    activity.from !== transaction.from ||
    activity.from !== operation.signerAddress ||
    activity.to !== transaction.to ||
    activity.valueBaseUnits !== transaction.value ||
    activity.nonce !== BigInt(transaction.nonce) ||
    activity.transactionHash !== transaction.hash ||
    activity.transactionHash !== operation.hash ||
    activity.createdAt !== operation.createdAt ||
    !Number.isSafeInteger(activity.updatedAt) ||
    activity.updatedAt < operation.updatedAt
  ) {
    throw new Error(
      "ERC-20 signed activity no longer matches its local review",
    );
  }
  return decodedErc20Facts(transaction);
}

function transactionEntry(
  view: PublicTransactionActivity,
  operation: TransactionOperation,
  networkSubmission: ActivityTimelineEntry["networkSubmission"],
  recordedSubmissionAt: number | null,
  status: ActivityTimelineStatus = view.activity.status,
): ActivityTimelineEntry {
  const activity = view.activity;
  const expectedKind =
    operation.profile === "native-transfer-type2-v1"
      ? "native-transfer"
      : operation.profile === "erc20-transfer-type2-v1"
        ? "erc20-transfer"
        : operation.profile === "eip7702-self-revocation-type4-v1"
          ? "eip7702-revocation"
          : operation.profile === "earn-workflow-contract-call-type2-v1"
            ? "earn-workflow-step"
            : "contract-call";
  if (activity.kind !== expectedKind) {
    throw new Error("Activity kind no longer matches its local review");
  }
  const base: ActivityTimelineEntryBase = {
    operationId: activity.operationId,
    chainId: activity.chainId,
    from: activity.from,
    nonce: activity.nonce,
    transactionHash: activity.transactionHash,
    createdAt: activity.createdAt,
    updatedAt: activity.updatedAt,
    recordedSubmissionAt,
    status,
    confirmations: activity.confirmations,
    networkSubmission,
    freshness: view.freshness,
    reorged: activity.reorged,
  };
  if (activity.kind === "erc20-transfer") {
    return Object.freeze({
      ...base,
      kind: "erc20-transfer",
      token: signedErc20Facts(operation, activity),
    });
  }
  if (activity.kind === "eip7702-revocation") {
    return Object.freeze({
      ...base,
      kind: "eip7702-revocation",
      authority: activity.from,
    });
  }
  return Object.freeze({
    ...base,
    kind: activity.kind,
    to: activity.to,
    valueBaseUnits: activity.valueBaseUnits,
  });
}

function staleTransactionEntry(
  view: PublicTransactionActivity,
  operation: TransactionOperation,
  networkSubmission: ActivityTimelineEntry["networkSubmission"],
  recordedSubmissionAt: number | null,
): ActivityTimelineEntry {
  const entry = transactionEntry(
    view,
    operation,
    networkSubmission,
    recordedSubmissionAt,
  );
  return Object.freeze({ ...entry, freshness: "stale" as const });
}

function isFinal(status: TransactionActivity["status"]): boolean {
  return status === "confirmed" || status === "failed";
}

function isPastMonitoringWindow(
  operation: TransactionOperation,
  nowMs: number,
): boolean {
  return nowMs >= operation.createdAt + ACTIVITY_MONITORING_WINDOW_MS;
}

function compareEntries(
  left: ActivityTimelineEntry,
  right: ActivityTimelineEntry,
): number {
  return (
    right.updatedAt - left.updatedAt ||
    right.createdAt - left.createdAt ||
    left.operationId.localeCompare(right.operationId)
  );
}

async function mapConcurrent<T>(
  inputs: readonly T[],
  limit: number,
  task: (input: T) => Promise<void>,
): Promise<void> {
  let cursor = 0;
  const worker = async () => {
    for (;;) {
      const index = cursor;
      cursor += 1;
      if (index >= inputs.length) return;
      await task(inputs[index] as T);
    }
  };
  const results = await Promise.allSettled(
    Array.from({ length: Math.min(limit, inputs.length) }, () => worker()),
  );
  const rejected = results.find(
    (result): result is PromiseRejectedResult => result.status === "rejected",
  );
  if (rejected) throw rejected.reason;
}

function submissionState(
  operation: TransactionOperation,
): ActivityTimelineEntry["networkSubmission"] {
  if (operation.state === "signed" || operation.state === "interrupted") {
    return "none";
  }
  return operation.state === "submitted" ? "recorded" : "uncertain";
}

function recordedSubmissionAt(operation: TransactionOperation): number | null {
  return operation.state === "submitted" ? operation.updatedAt : null;
}

/**
 * Builds one privacy-minimal outgoing timeline. It never mutates the outbox,
 * retries submission, broadcasts bytes, or calls a native signing boundary.
 */
export async function readActivityTimeline(
  database: SQLiteDatabase,
  options: ReadActivityTimelineOptions = {},
): Promise<ActivityTimelineReadResult> {
  const deps = dependencies(options.dependencies);
  assertActive(options.signal);
  const nowMs = safeNow(deps.nowMs);
  const operations = await deps.listOperations(database);
  assertActive(options.signal);

  const newest = [...operations]
    .sort(
      (left, right) =>
        right.updatedAt - left.updatedAt ||
        right.createdAt - left.createdAt ||
        left.operationId.localeCompare(right.operationId),
    )
    .slice(0, MAX_ACTIVITY_TIMELINE_ENTRIES);
  const truncated = operations.length > newest.length;
  const entries = new Map<string, ActivityTimelineEntry>();
  const liveViews = new Map<string, PublicTransactionActivity>();
  const refreshable: TransactionOperation[] = [];

  for (const operation of newest) {
    if (operation.state === "reviewing") continue;
    if (operation.state === "interrupted") {
      entries.set(operation.operationId, interruptedEntry(operation));
      continue;
    }
    const activity = createTransactionActivity(activitySource(operation));
    if (!activity) continue;
    const durable = rememberView(durableView(operation, activity));
    const previous = matchingPrevious(
      options.previous?.get(operation.operationId),
      operation,
      activity,
    );
    if (
      previous &&
      previous.activity.operationId === operation.operationId &&
      previous.activity.transactionHash === activity.transactionHash &&
      previous.operationConfigFingerprint === operation.configFingerprint &&
      isFinal(previous.activity.status)
    ) {
      // Keep the observer-issued wrapper as the opaque reorg-history
      // capability, but expose its display projection only as stale fallback
      // until this cycle rechecks it.
      liveViews.set(operation.operationId, previous);
      entries.set(
        operation.operationId,
        staleTransactionEntry(
          previous,
          operation,
          submissionState(operation),
          recordedSubmissionAt(operation),
        ),
      );
      refreshable.push(operation);
      continue;
    }
    if (isPastMonitoringWindow(operation, nowMs)) {
      liveViews.set(operation.operationId, durable);
      entries.set(
        operation.operationId,
        transactionEntry(
          durable,
          operation,
          submissionState(operation),
          recordedSubmissionAt(operation),
          "monitoring-stopped",
        ),
      );
      continue;
    }
    liveViews.set(operation.operationId, durable);
    entries.set(
      operation.operationId,
      transactionEntry(
        durable,
        operation,
        submissionState(operation),
        recordedSubmissionAt(operation),
      ),
    );
    if (activity.status !== "signed") refreshable.push(operation);
  }

  let refreshFailed = refreshable.length > MAX_ACTIVITY_REFRESH_ENTRIES;
  const ports: TransactionActivityReadPorts = Object.freeze({
    createReadPort: deps.createReadPort,
  });
  await mapConcurrent(
    refreshable.slice(0, MAX_ACTIVITY_REFRESH_ENTRIES),
    MAX_ACTIVITY_REFRESH_CONCURRENCY,
    async (operation) => {
      assertActive(options.signal);
      try {
        const previous = options.previous?.get(operation.operationId);
        const refreshed = await deps.refreshActivity(
          database,
          operation.operationId,
          ports,
          {
            ...(previous && issuedTimelineViews.has(previous)
              ? { previous }
              : {}),
            ...(options.signal ? { signal: options.signal } : {}),
            nowMs: deps.nowMs,
          },
        );
        assertActive(options.signal);
        rememberView(refreshed);
        liveViews.set(operation.operationId, refreshed);
        entries.set(
          operation.operationId,
          transactionEntry(
            refreshed,
            operation,
            submissionState(operation),
            recordedSubmissionAt(operation),
          ),
        );
        if (refreshed.freshness !== "fresh") refreshFailed = true;
      } catch {
        assertActive(options.signal);
        const retained = liveViews.get(operation.operationId);
        if (retained && isFinal(retained.activity.status)) {
          entries.set(
            operation.operationId,
            staleTransactionEntry(
              retained,
              operation,
              submissionState(operation),
              recordedSubmissionAt(operation),
            ),
          );
        }
        refreshFailed = true;
      }
    },
  );
  assertActive(options.signal);

  const ordered = Object.freeze([...entries.values()].sort(compareEntries));
  return Object.freeze({
    snapshot: Object.freeze({
      phase: refreshFailed ? "stale" : "ready",
      entries: ordered,
      refreshedAtMs: nowMs,
      truncated,
    }),
    liveViews,
    operations: Object.freeze(newest),
  });
}

export interface ActivityTimelineObserver {
  start(): void;
  refresh(): Promise<void>;
  stop(): void;
}

export interface CreateActivityTimelineObserverOptions {
  readonly database: SQLiteDatabase;
  readonly publish: (snapshot: ActivityTimelineSnapshot) => void;
  /**
   * Best-effort post-publication hook for local convenience state. It receives
   * only fresh receipt-success evidence and cannot affect Activity authority.
   */
  readonly onFreshConfirmedLocalSend?: (
    operation: TransactionOperation,
    observed: Readonly<{
      readonly status: "confirmed";
      readonly receiptStatus: "0x1";
      readonly confirmedAt: number;
    }>,
  ) => void | Promise<void>;
  readonly dependencies?: Partial<ActivityTimelineReadDependencies>;
  readonly intervalMs?: number;
}

/** Focus-owned polling controller: one cycle at a time, scheduled after settle. */
export function createActivityTimelineObserver(
  options: CreateActivityTimelineObserverOptions,
): ActivityTimelineObserver {
  const intervalMs = options.intervalMs ?? ACTIVITY_REFRESH_INTERVAL_MS;
  if (
    !Number.isSafeInteger(intervalMs) ||
    intervalMs < 1_000 ||
    intervalMs > 60_000
  ) {
    throw new Error("Invalid activity refresh interval");
  }
  let active = false;
  let generation = 0;
  let controller: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<void> | undefined;
  let previous = new Map<string, PublicTransactionActivity>();
  const reportedFreshConfirmations = new Set<string>();

  const clearTimer = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };

  const schedule = (expectedGeneration: number) => {
    clearTimer();
    if (!active || generation !== expectedGeneration) return;
    timer = setTimeout(() => void refresh(), intervalMs);
  };

  const refresh = (): Promise<void> => {
    if (!active) return Promise.resolve();
    if (running) return running;
    clearTimer();
    const expectedGeneration = generation;
    const nextController = new AbortController();
    controller = nextController;
    const cycle = readActivityTimeline(options.database, {
      signal: nextController.signal,
      previous,
      ...(options.dependencies ? { dependencies: options.dependencies } : {}),
    })
      .then((result) => {
        if (
          active &&
          generation === expectedGeneration &&
          !nextController.signal.aborted
        ) {
          previous = new Map(result.liveViews);
          options.publish(result.snapshot);
          if (options.onFreshConfirmedLocalSend) {
            const confirmedAt = result.snapshot.refreshedAtMs;
            if (confirmedAt !== null) {
              for (const operation of result.operations) {
                const view = result.liveViews.get(operation.operationId);
                if (
                  operation.state !== "submitted" ||
                  view?.freshness !== "fresh" ||
                  view.activity.status !== "confirmed" ||
                  view.activity.receipt?.status !== 1
                ) {
                  reportedFreshConfirmations.delete(operation.operationId);
                  continue;
                }
                if (reportedFreshConfirmations.has(operation.operationId)) {
                  continue;
                }
                reportedFreshConfirmations.add(operation.operationId);
                Promise.resolve(
                  options.onFreshConfirmedLocalSend(operation, {
                    status: "confirmed",
                    receiptStatus: "0x1",
                    confirmedAt,
                  }),
                ).catch(() => {
                  // Convenience history must never affect published evidence.
                  reportedFreshConfirmations.delete(operation.operationId);
                });
              }
            }
          }
        }
      })
      .catch((error: unknown) => {
        if (
          active &&
          generation === expectedGeneration &&
          !(error instanceof ActivityTimelineInterruptedError)
        ) {
          options.publish(
            Object.freeze({
              phase: "error",
              entries: EMPTY_ENTRIES,
              refreshedAtMs: null,
              truncated: false,
            }),
          );
        }
      })
      .finally(() => {
        if (controller === nextController) controller = undefined;
        if (running === cycle) running = undefined;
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
      options.publish(LOADING_ACTIVITY_TIMELINE_SNAPSHOT);
      void refresh();
    },
    refresh,
    stop() {
      if (!active && !running) {
        options.publish(PRIVATE_ACTIVITY_TIMELINE_SNAPSHOT);
        return;
      }
      active = false;
      generation += 1;
      clearTimer();
      controller?.abort();
      controller = undefined;
      previous.clear();
      reportedFreshConfirmations.clear();
      options.publish(PRIVATE_ACTIVITY_TIMELINE_SNAPSHOT);
    },
  });
}
