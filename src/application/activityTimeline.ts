import type { SQLiteDatabase } from "expo-sqlite";
import { getCreateAddress, Transaction } from "ethers";

import { RpcRouter, computeRpcConfigFingerprint } from "../adapters/rpc/router";
import {
  listWalletConnectActivityEvents,
  type WalletConnectActivityOutcome,
} from "../adapters/sqlite/activityEvents";
import { listEvmChainConfigs } from "../adapters/sqlite/chains";
import { readAccountRegistry } from "../adapters/sqlite/accountRegistry";
import { listOnchainObservations } from "../adapters/sqlite/onchainActivity";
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
import {
  namedActivityCall,
  type OnchainAction,
} from "../domain/onchainActivity";
import { decodeErc20TransferCalldata } from "../domain/erc20TransferPreflight";
import { listIncomingErc20Activity } from "./incomingErc20Activity";
import type { RpcPort } from "../ports/rpc";
import {
  refreshPublicTransactionActivity,
  type PublicTransactionActivity,
  type TransactionActivityReadPorts,
} from "./transactionActivity";

export const ACTIVITY_MONITORING_WINDOW_MS = 30 * 24 * 60 * 60 * 1_000;
export const ACTIVITY_REFRESH_INTERVAL_MS = 15_000;
export const ACTIVITY_IN_FLIGHT_REFRESH_INTERVAL_MS = 4_000;
export const MAX_ACTIVITY_TIMELINE_ENTRIES = 250;
export const MAX_ACTIVITY_REFRESH_ENTRIES = 24;
export const MAX_ACTIVITY_REFRESH_CONCURRENCY = 3;

export type ActivityTimelineStatus =
  | TransactionActivity["status"]
  | "interrupted"
  | "monitoring-stopped"
  | WalletConnectActivityOutcome;
export type TransactionActivityTimelineStatus =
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
  readonly status: TransactionActivityTimelineStatus;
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
  readonly kind: "contract-call" | "contract-deployment";
  readonly action?: OnchainAction;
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
export type TransactionActivityTimelineEntry =
  | NativeTransferActivityTimelineEntry
  | EarnWorkflowActivityTimelineEntry
  | ContractCallActivityTimelineEntry
  | Erc20TransferActivityTimelineEntry
  | Eip7702RevocationActivityTimelineEntry;

/** A local, deliberately lossy post-settlement WalletConnect projection. */
export interface WalletConnectActivityTimelineEntry {
  readonly kind: "walletconnect-request";
  readonly operationId: `wcevt:${string}`;
  readonly chainId: `eip155:${string}`;
  readonly accountAddress: string;
  readonly methodClass:
    | "accounts"
    | "personal-sign"
    | "eip712"
    | "send-transaction"
    | "wallet-call"
    | "chain";
  readonly status: WalletConnectActivityOutcome;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly freshness: "local";
  readonly confirmations?: never;
  readonly recordedSubmissionAt?: never;
  readonly networkSubmission?: never;
}

/** Confirmed Transfer log facts from a bounded configured-RPC scan only. */
export interface IncomingErc20ActivityTimelineEntry {
  readonly kind: "incoming-erc20";
  readonly operationId: `inc20:${string}`;
  readonly chainId: `eip155:${string}`;
  readonly accountAddress: string;
  readonly contractAddress: string;
  readonly amountBaseUnits: bigint;
  readonly transactionHash: `0x${string}`;
  readonly blockNumber: bigint;
  readonly blockHash: `0x${string}`;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly status: "confirmed";
  readonly freshness: "local";
  readonly confirmations?: never;
  readonly recordedSubmissionAt?: never;
  readonly networkSubmission?: never;
}

export interface OnchainActivityTimelineEntry {
  readonly kind: "onchain";
  readonly operationId: `onchain:${string}`;
  readonly accountAddress: string;
  readonly chainId: `eip155:${string}`;
  readonly transactionHash: string;
  readonly from: string;
  readonly to: string | null;
  readonly action: OnchainAction;
  readonly valueBaseUnits: bigint;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly status: "confirmed" | "failed";
  readonly freshness: "local";
  readonly confirmations?: never;
  readonly recordedSubmissionAt?: never;
  readonly networkSubmission?: never;
}

export type ActivityTimelineEntry =
  | TransactionActivityTimelineEntry
  | WalletConnectActivityTimelineEntry
  | IncomingErc20ActivityTimelineEntry
  | OnchainActivityTimelineEntry;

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
  /** Test/composed readers can opt out of supplemental SQLite projections. */
  readonly includeSupplemental?: boolean;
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

/**
 * Projects one timeline onto the currently selected Wallet account. Activity
 * is an account surface: switching accounts must never leave another
 * account's local transaction, WalletConnect, or incoming-token history on
 * screen, even briefly while public evidence refreshes.
 */
export function scopeActivityTimelineToAccount(
  snapshot: ActivityTimelineSnapshot,
  accountAddress: string,
): ActivityTimelineSnapshot {
  const selectedAddress = accountAddress.toLowerCase();
  return Object.freeze({
    ...snapshot,
    entries: Object.freeze(
      snapshot.entries.filter(
        (entry) =>
          (entry.kind === "walletconnect-request" ||
          entry.kind === "incoming-erc20" ||
          entry.kind === "onchain"
            ? entry.accountAddress
            : entry.from
          ).toLowerCase() === selectedAddress,
      ),
    ),
  });
}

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
): TransactionActivityTimelineEntry {
  const transaction = Transaction.from(operation.unsignedTransaction);
  if (
    transaction.type !== 2 ||
    transaction.signature !== null ||
    (transaction.to === null &&
      operation.profile !== "single-contract-call-type2-v1") ||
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
  const action = namedActivityCall(
    operation.chainId,
    transaction.to,
    transaction.data,
    transaction.value,
  );
  return Object.freeze({
    ...base,
    kind:
      operation.profile === "native-transfer-type2-v1"
        ? "native-transfer"
        : transaction.to === null
          ? "contract-deployment"
          : "contract-call",
    to:
      transaction.to ??
      getCreateAddress({
        from: operation.signerAddress,
        nonce: transaction.nonce,
      }),
    valueBaseUnits: transaction.value,
    ...(action && { action }),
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
  networkSubmission: TransactionActivityTimelineEntry["networkSubmission"],
  recordedSubmissionAt: number | null,
  status: TransactionActivityTimelineStatus = view.activity.status,
): TransactionActivityTimelineEntry {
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
            : activity.kind === "contract-deployment" &&
                Transaction.from(operation.unsignedTransaction).to === null
              ? "contract-deployment"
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
  const action =
    activity.kind === "contract-call"
      ? namedActivityCall(
          operation.chainId,
          activity.to,
          Transaction.from(operation.unsignedTransaction).data,
          activity.valueBaseUnits,
        )
      : undefined;
  return Object.freeze({
    ...base,
    kind: activity.kind,
    to: activity.to,
    valueBaseUnits: activity.valueBaseUnits,
    ...(action && { action }),
  });
}

function staleTransactionEntry(
  view: PublicTransactionActivity,
  operation: TransactionOperation,
  networkSubmission: TransactionActivityTimelineEntry["networkSubmission"],
  recordedSubmissionAt: number | null,
): TransactionActivityTimelineEntry {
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

function capTimelineEntries(
  entries: Iterable<ActivityTimelineEntry>,
): Readonly<{
  entries: readonly ActivityTimelineEntry[];
  truncated: boolean;
}> {
  const ordered = [...entries].sort(compareEntries);
  let localCount = 0;
  const visible = ordered.filter(
    (entry) =>
      entry.kind === "onchain" || ++localCount <= MAX_ACTIVITY_TIMELINE_ENTRIES,
  );
  return Object.freeze({
    entries: Object.freeze(visible),
    truncated: localCount > MAX_ACTIVITY_TIMELINE_ENTRIES,
  });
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
): TransactionActivityTimelineEntry["networkSubmission"] {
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

  // These reads contain only explicitly bounded local projections. They do
  // not refresh, infer, or broaden network-history authority.
  const includeSupplemental =
    options.includeSupplemental ?? options.dependencies === undefined;
  let supplemental: readonly [
    Awaited<ReturnType<typeof listWalletConnectActivityEvents>>,
    Awaited<ReturnType<typeof listIncomingErc20Activity>>,
    Awaited<ReturnType<typeof listEvmChainConfigs>>,
    Awaited<ReturnType<typeof readAccountRegistry>>,
  ] = [[], [], [], { accounts: [], selected: null }];
  if (includeSupplemental) {
    try {
      supplemental = await Promise.all([
        listWalletConnectActivityEvents(database),
        listIncomingErc20Activity(database),
        listEvmChainConfigs(database),
        readAccountRegistry(database),
      ]);
    } catch {
      // Optional request and discovery projections must not hide the durable
      // local transaction outbox. A later observer cycle can restore them.
    }
  }
  const [walletConnectEvents, incomingErc20, chains, accountRegistry] =
    supplemental;
  assertActive(options.signal);
  const accountAddresses = new Map<string, string>(
    accountRegistry.accounts.map(({ id, address }) => [id, address]),
  );

  const newest = [...operations].sort(
    (left, right) =>
      right.updatedAt - left.updatedAt ||
      right.createdAt - left.createdAt ||
      left.operationId.localeCompare(right.operationId),
  );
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

  for (const event of walletConnectEvents) {
    if (accountAddresses.get(event.accountId) !== event.accountAddress) {
      continue;
    }
    entries.set(
      event.activityId,
      Object.freeze({
        kind: "walletconnect-request" as const,
        operationId: event.activityId,
        chainId: event.chainId,
        accountAddress: event.accountAddress,
        methodClass: event.methodClass,
        status: event.outcome,
        createdAt: event.occurredAtMs,
        updatedAt: event.occurredAtMs,
        freshness: "local" as const,
      }),
    );
  }
  const currentIncomingFingerprints = new Map(
    chains
      .filter((chain) => chain.enabled)
      .map((chain) => [
        chain.id,
        computeRpcConfigFingerprint({
          chainId: chain.id,
          endpoints: chain.rpcEndpoints,
        }),
      ]),
  );
  const localHashes = new Set(
    operations.flatMap((operation) =>
      operation.hash ? [`${operation.chainId}/${operation.hash}`] : [],
    ),
  );
  const selected = accountRegistry.selected;
  const incomingAnchors = new Set<string>();
  for (const entry of incomingErc20) {
    const hashKey = `${entry.chainId}/${entry.transactionHash}`;
    if (localHashes.has(hashKey)) continue;
    if (
      currentIncomingFingerprints.get(entry.chainId) !==
        entry.configFingerprint ||
      accountAddresses.get(entry.accountId) !== entry.accountAddress
    ) {
      continue;
    }
    if (entry.accountId === selected?.id)
      incomingAnchors.add(`${hashKey}/${entry.blockHash}`);
    entries.set(
      entry.activityId,
      Object.freeze({
        kind: "incoming-erc20" as const,
        operationId: entry.activityId,
        chainId: entry.chainId,
        accountAddress: entry.accountAddress,
        contractAddress: entry.contractAddress,
        amountBaseUnits: entry.amountBaseUnits,
        transactionHash: entry.transactionHash,
        blockNumber: entry.blockNumber,
        blockHash: entry.blockHash,
        createdAt: entry.observedAtMs,
        updatedAt: entry.observedAtMs,
        status: "confirmed" as const,
        freshness: "local" as const,
      }),
    );
  }
  if (includeSupplemental && selected) {
    try {
      const observations = await listOnchainObservations(
        database,
        selected.id,
        chains,
      );
      for (const observation of observations) {
        const hashKey = `${observation.chainId}/${observation.transactionHash}`;
        if (localHashes.has(hashKey)) continue;
        if (
          observation.success &&
          observation.action === "Receive tokens" &&
          incomingAnchors.has(`${hashKey}/${observation.blockHash}`)
        )
          continue;
        const operationId = `onchain:${hashKey}` as const;
        entries.set(
          operationId,
          Object.freeze({
            kind: "onchain",
            operationId,
            accountAddress: selected.address,
            chainId: observation.chainId,
            transactionHash: observation.transactionHash,
            from: observation.from,
            to: observation.to,
            action: observation.action,
            valueBaseUnits: BigInt(observation.value),
            createdAt: observation.timestampMs,
            updatedAt: observation.timestampMs,
            status: observation.success ? "confirmed" : "failed",
            freshness: "local",
          }),
        );
      }
    } catch {
      // Retained outside activity must not hide the local timeline.
    }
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

  const capped = capTimelineEntries(entries.values());
  return Object.freeze({
    snapshot: Object.freeze({
      phase: refreshFailed ? "stale" : "ready",
      entries: capped.entries,
      refreshedAtMs: nowMs,
      truncated: capped.truncated,
    }),
    liveViews,
    operations: Object.freeze(newest),
  });
}

export interface ActivityTimelineObserver {
  start(): void;
  /** Stops polling without withdrawing the last foreground publication. */
  pause(): void;
  refresh(afterCurrent?: boolean): Promise<void>;
  /** Withdraws public state and clears every retained live view. */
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
  let hasVisibleSnapshot = false;
  let nextIntervalMs = intervalMs;
  const reportedFreshConfirmations = new Set<string>();

  const clearTimer = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };

  const schedule = (expectedGeneration: number) => {
    clearTimer();
    if (!active || generation !== expectedGeneration) return;
    timer = setTimeout(() => void refresh(), nextIntervalMs);
  };

  const refresh = (afterCurrent = false): Promise<void> => {
    if (!active) return Promise.resolve();
    if (running) {
      if (!afterCurrent) return running;
      // The current read may have started before an incoming scan committed.
      const queuedGeneration = generation;
      return running.then(() =>
        generation === queuedGeneration ? refresh() : undefined,
      );
    }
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
          hasVisibleSnapshot = true;
          nextIntervalMs = result.snapshot.entries.some(
            (entry) =>
              "networkSubmission" in entry &&
              (entry.status === "signed" ||
                entry.status === "uncertain" ||
                entry.status === "submitted" ||
                entry.status === "reorged"),
          )
            ? Math.min(intervalMs, ACTIVITY_IN_FLIGHT_REFRESH_INTERVAL_MS)
            : intervalMs;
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
          hasVisibleSnapshot = true;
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
      if (!hasVisibleSnapshot) {
        options.publish(LOADING_ACTIVITY_TIMELINE_SNAPSHOT);
      }
      void refresh();
    },
    pause() {
      if (!active && !running) return;
      active = false;
      generation += 1;
      clearTimer();
      controller?.abort();
      controller = undefined;
    },
    refresh,
    stop() {
      active = false;
      generation += 1;
      clearTimer();
      controller?.abort();
      controller = undefined;
      previous.clear();
      hasVisibleSnapshot = false;
      nextIntervalMs = intervalMs;
      reportedFreshConfirmations.clear();
      options.publish(PRIVATE_ACTIVITY_TIMELINE_SNAPSHOT);
    },
  });
}
