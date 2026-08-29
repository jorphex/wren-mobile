import { keccak256, toUtf8Bytes, Transaction } from "ethers";

import {
  createEip1559ReplacementIntent,
  editEip1559EnvelopeFees,
  Eip1559EnvelopeError,
  snapshotEip1559Envelope,
  type Eip1559Envelope,
  type Eip1559FeeEditInput,
  type Eip1559ReplacementIntent,
} from "../domain/eip1559Envelope";
import { createSecretAccount } from "../domain/account";
import type {
  TransactionReplacementAttempt,
  TransactionReplacementLineage,
  TransactionReplacementReceipt,
} from "../adapters/sqlite/transactionReplacement";

const HASH = /^0x[0-9a-f]{64}$/u;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/u;
const CHAIN = /^eip155:[1-9][0-9]*$/u;
const QUANTITY = /^0x(?:0|[1-9a-f][0-9a-f]*)$/u;
const MAX_DATE = 8_640_000_000_000_000;
export const MAX_TRANSACTION_REPLACEMENT_DEADLINE_MS = 30_000;

export type TransactionReplacementUnavailableReason =
  | "original-not-local"
  | "original-not-submitted"
  | "original-not-type2"
  | "original-receipt-observed"
  | "configuration-changed"
  | "already-pending"
  | "submission-uncertain"
  | "replacement-confirmed"
  | "nonce-advanced-unconfirmed"
  | "fee-market-unavailable"
  | "cancellation-gas-unavailable"
  | "insufficient-funds"
  | "evidence-expired"
  | "evidence-changed"
  | "replacement-collision"
  | "replacement-unavailable";

export class TransactionReplacementApplicationError extends Error {
  constructor(
    readonly code:
      "invalid-port-result" | "invalid-clock" | "random-unavailable",
  ) {
    super("Transaction replacement application failed: " + code);
    this.name = "TransactionReplacementApplicationError";
  }
}

/** Narrow application/persistence boundary. The SQLite adapter implements it. */
export interface TransactionReplacementPersistencePort {
  admitLineage(input: {
    readonly originalOperationId: unknown;
    readonly createdAt: unknown;
  }): Promise<TransactionReplacementLineage>;
  readLineage(
    lineageId: unknown,
  ): Promise<TransactionReplacementLineage | null>;
  readAttempt(
    attemptId: unknown,
  ): Promise<TransactionReplacementAttempt | null>;
  readActiveAttempt(
    lineageId: unknown,
  ): Promise<TransactionReplacementAttempt | null>;
  beginAttempt(input: {
    readonly attemptId: unknown;
    readonly lineageId: unknown;
    readonly intent: unknown;
    readonly candidateUnsignedTransactions: unknown;
    readonly createdAt: unknown;
    readonly updatedAt: unknown;
  }): Promise<TransactionReplacementAttempt>;
  interruptAttempt(input: unknown): Promise<TransactionReplacementAttempt>;
  discardRecoveredSignedAttempt(
    input: unknown,
  ): Promise<TransactionReplacementAttempt>;
  markSignedResolutionRequired(
    input: unknown,
  ): Promise<TransactionReplacementAttempt>;
  recordSignedAttempt(input: {
    readonly attemptId: unknown;
    readonly expectedUpdatedAt: unknown;
    readonly rawTransaction: unknown;
    readonly hash: unknown;
    readonly updatedAt: unknown;
  }): Promise<TransactionReplacementAttempt>;
  beginSubmission(input: unknown): Promise<TransactionReplacementAttempt>;
  /** One explicit retry of the exact persisted raw/hash after uncertainty. */
  beginExactRetry(input: unknown): Promise<TransactionReplacementAttempt>;
  markSubmissionUncertain(
    input: unknown,
  ): Promise<TransactionReplacementAttempt>;
  markSubmitted(input: unknown): Promise<TransactionReplacementAttempt>;
  recordReceipt(input: {
    readonly attemptId: unknown;
    readonly expectedUpdatedAt: unknown;
    readonly updatedAt: unknown;
    readonly receipt: TransactionReplacementReceipt;
  }): Promise<TransactionReplacementAttempt>;
  recordOriginalReceipt(input: {
    readonly attemptId: unknown;
    readonly expectedUpdatedAt: unknown;
    readonly updatedAt: unknown;
    readonly receipt: TransactionReplacementReceipt;
  }): Promise<TransactionReplacementAttempt>;
}

/** Configured-RPC evidence only; no signer, broadcast, or native authority. */
export interface TransactionReplacementPreflightPort {
  observeReplacement(input: {
    readonly replacementKind: "speed-up" | "cancel";
    readonly lineage: TransactionReplacementLineage;
    readonly observedAtMs?: number;
    readonly expiresAtMs?: number;
    /** Current child remains in local candidates but cannot block itself. */
    readonly excludingAttemptId?: string;
    readonly signal?: AbortSignal;
  }): Promise<unknown>;
}

/** Dedicated native pair-review seam, not generic transaction signing. */
export interface TransactionReplacementNativeReviewPort {
  reviewReplacement(input: {
    readonly attemptId: string;
    readonly replacementKind: "speed-up" | "cancel";
    readonly semantics: "attempt-only";
    readonly profile: "eip1559-replacement-type2-v1";
    readonly originalHash: string;
    readonly originalRawTransaction: string;
    readonly signer: TransactionReplacementNativeSigner;
    readonly chain: TransactionReplacementNativeChain;
    readonly replacementUnsignedTransaction: string;
    /** Strict raw-keccak ascending set; domain fingerprints never cross this seam. */
    readonly candidateUnsignedTransactions: readonly Readonly<{
      readonly unsignedSerialized: string;
    }>[];
    readonly intentFingerprint: string;
    readonly configFingerprint: string;
    readonly observedAtMs: number;
    readonly evidenceExpiresAtMs: number;
    readonly additionalFee: Eip1559ReplacementIntent["additionalFee"];
    readonly signal?: AbortSignal;
  }): Promise<unknown>;
  /** Idempotently interrupts only the exact in-flight replacement review. */
  cancelReplacement(attemptId: string): Promise<void>;
}

export interface TransactionReplacementNativeSigner {
  readonly id: string;
  readonly type: "seed" | "private-key";
  readonly address: string;
  readonly vaultId: string;
  readonly derivationPath: string | null;
}

export interface TransactionReplacementNativeChain {
  readonly id: string;
  readonly name: string;
  readonly testnet: boolean;
}

export interface TransactionReplacementNativeAuthority {
  readonly signer: TransactionReplacementNativeSigner;
  readonly chain: TransactionReplacementNativeChain;
  readonly configFingerprint: string;
}

/** Re-reads the selected account and enabled configured chain; never SQLite. */
export interface TransactionReplacementAuthorityPort {
  readReplacementAuthority(input: {
    readonly signerAccountId: string;
    readonly signerAddress: string;
    readonly chainId: string;
    readonly signal?: AbortSignal;
  }): Promise<unknown>;
}

export interface TransactionReplacementSubmissionPort {
  submitReplacement(input: {
    readonly attemptId: string;
    readonly chainId: string;
    readonly configFingerprint: string;
    readonly rawTransaction: string;
    readonly transactionHash: string;
    readonly signal?: AbortSignal;
  }): Promise<unknown>;
}

export interface TransactionReplacementReceiptRecoveryEvidence {
  readonly initialAuthority: Readonly<{
    readonly chainId: string;
    readonly configFingerprint: string;
  }>;
  readonly firstReplacementReceipt: TransactionReplacementReceipt | null;
  readonly firstOriginalReceipt: TransactionReplacementReceipt | null;
  readonly finalAuthority: Readonly<{
    readonly chainId: string;
    readonly configFingerprint: string;
  }>;
  readonly finalReplacementReceipt: TransactionReplacementReceipt | null;
  readonly finalOriginalReceipt: TransactionReplacementReceipt | null;
}

/**
 * Receipt-only recovery coordinator. It must read the exact hash twice around
 * a final configured-RPC authority re-read; a nonce is intentionally absent.
 */
export interface TransactionReplacementReceiptPort {
  getReplacementReceipt(input: {
    readonly chainId: string;
    readonly configFingerprint: string;
    readonly replacementTransactionHash: string;
    readonly originalTransactionHash: string;
    readonly signal?: AbortSignal;
  }): Promise<TransactionReplacementReceiptRecoveryEvidence>;
}

export interface TransactionFeeEditPreflightPort {
  rebuildFeeEdit(input: {
    readonly original: Eip1559Envelope;
    readonly signal?: AbortSignal;
  }): Promise<unknown>;
}

export interface TransactionFeeEditCommitment {
  readonly kind: "eip1559-fee-edit-review";
  readonly semantics: "new-reviewed-commitment";
  readonly original: Eip1559Envelope;
  readonly edited: Eip1559Envelope;
  readonly configFingerprint: string;
  readonly preflightFingerprint: string;
  readonly observedAtMs: number;
  readonly expiresAtMs: number;
  readonly broadcastable: false;
}

export type PrepareTransactionReplacementResult =
  | Readonly<{
      outcome: "ready";
      lineage: TransactionReplacementLineage;
      attempt: TransactionReplacementAttempt;
      intent: Eip1559ReplacementIntent;
    }>
  | Readonly<{
      outcome: "unavailable";
      reason: TransactionReplacementUnavailableReason;
      activeAttempt?: TransactionReplacementAttempt;
    }>;

export type SignTransactionReplacementResult =
  | Readonly<{ outcome: "signed"; attempt: TransactionReplacementAttempt }>
  | Readonly<{
      outcome: "rejected" | "expired" | "interrupted";
      attempt: TransactionReplacementAttempt;
    }>
  | Readonly<{
      outcome: "unavailable";
      reason: TransactionReplacementUnavailableReason;
      attempt: TransactionReplacementAttempt;
    }>;

export type SubmitTransactionReplacementResult =
  | Readonly<{
      outcome: "submitted" | "uncertain";
      attempt: TransactionReplacementAttempt;
    }>
  | Readonly<{
      outcome: "unavailable";
      reason: TransactionReplacementUnavailableReason;
      attempt: TransactionReplacementAttempt;
    }>;

export type ReconcileTransactionReplacementResult = Readonly<{
  outcome:
    | "confirmed-success"
    | "receipted-reverted"
    | "original-confirmed"
    | "pending"
    | "uncertain";
  attempt: TransactionReplacementAttempt;
}>;

/** Explicit user resolution for an unsubmitted child found after a restart. */
export async function discardRecoveredSignedTransactionReplacement(
  persistence: TransactionReplacementPersistencePort,
  input: Readonly<{ attemptId: unknown; nowMs?: () => number }>,
): Promise<TransactionReplacementAttempt> {
  const clock = input.nowMs ?? Date.now;
  const attempt = await persistence.readAttempt(input.attemptId);
  if (attempt === null || attempt.state !== "signed-resolution-required") {
    throw new TransactionReplacementApplicationError("invalid-port-result");
  }
  return persistence.discardRecoveredSignedAttempt({
    attemptId: attempt.attemptId,
    expectedUpdatedAt: attempt.updatedAt,
    updatedAt: later(clock, attempt.updatedAt),
  });
}

interface Observation {
  readonly chainId: string;
  readonly signer: string;
  readonly configFingerprint: string;
  readonly observedAtMs: number;
  readonly expiresAtMs: number;
  readonly originalReceipt: unknown;
  readonly latestNonce: unknown;
  readonly replacementLifecycle: unknown;
  readonly liveSameNonce: unknown;
  readonly market: unknown;
  /** Exact configured-RPC balance at the immutable preflight anchor. */
  readonly availableBalance: unknown;
  readonly additionalFee: unknown;
  readonly cancellationGasLimit?: unknown;
}

interface FreshReplacementIntent {
  readonly intent: Eip1559ReplacementIntent;
  readonly candidateEnvelopes: readonly Eip1559Envelope[];
}

function exact(
  candidate: unknown,
  keys: readonly string[],
): Record<string, unknown> {
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
    throw new TransactionReplacementApplicationError("invalid-port-result");
  }
  try {
    const object = candidate as object;
    const own = Reflect.ownKeys(object);
    if (
      (Object.getPrototypeOf(object) !== Object.prototype &&
        Object.getPrototypeOf(object) !== null) ||
      own.length !== keys.length ||
      own.some((key) => typeof key !== "string" || !keys.includes(key))
    ) {
      throw new Error("invalid");
    }
    const result: Record<string, unknown> = Object.create(null) as Record<
      string,
      unknown
    >;
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(object, key);
      if (!descriptor?.enumerable || !("value" in descriptor))
        throw new Error("invalid");
      result[key] = descriptor.value;
    }
    return result;
  } catch {
    throw new TransactionReplacementApplicationError("invalid-port-result");
  }
}

function readNow(clock: () => number): number {
  let value: unknown;
  try {
    value = clock();
  } catch {
    throw new TransactionReplacementApplicationError("invalid-clock");
  }
  if (
    !Number.isSafeInteger(value) ||
    (value as number) <= 0 ||
    (value as number) > MAX_DATE
  ) {
    throw new TransactionReplacementApplicationError("invalid-clock");
  }
  return value as number;
}

function later(clock: () => number, previous: number): number {
  const minimum = previous + 1;
  if (!Number.isSafeInteger(minimum))
    throw new TransactionReplacementApplicationError("invalid-clock");
  return Math.max(readNow(clock), minimum);
}

interface ReplacementDeadline {
  readonly signal: AbortSignal;
  dispose(): void;
}

function replacementDeadline(parent?: AbortSignal): ReplacementDeadline {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (parent?.aborted) controller.abort();
  else parent?.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(abort, MAX_TRANSACTION_REPLACEMENT_DEADLINE_MS);
  return Object.freeze({
    signal: controller.signal,
    dispose() {
      clearTimeout(timer);
      parent?.removeEventListener("abort", abort);
    },
  });
}

async function bounded<T>(
  deadline: ReplacementDeadline,
  work: () => Promise<T>,
): Promise<T> {
  if (deadline.signal.aborted) {
    throw new TransactionReplacementApplicationError("invalid-port-result");
  }
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const finish = (complete: (value: T) => void, value: T) => {
      if (settled) return;
      settled = true;
      deadline.signal.removeEventListener("abort", abort);
      complete(value);
    };
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      deadline.signal.removeEventListener("abort", abort);
      reject(error);
    };
    const abort = () =>
      fail(new TransactionReplacementApplicationError("invalid-port-result"));
    deadline.signal.addEventListener("abort", abort, { once: true });
    work().then(
      (value) => {
        finish(resolve, value);
      },
      (error: unknown) => {
        fail(error);
      },
    );
  });
}

async function boundedPortCall<T>(
  signal: AbortSignal | undefined,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const deadline = replacementDeadline(signal);
  try {
    return await bounded(deadline, () => work(deadline.signal));
  } finally {
    deadline.dispose();
  }
}

async function newAttemptId(
  randomBytes: (size: number) => Promise<Uint8Array>,
): Promise<string> {
  let bytes: Uint8Array;
  try {
    bytes = await randomBytes(16);
  } catch {
    throw new TransactionReplacementApplicationError("random-unavailable");
  }
  if (!(bytes instanceof Uint8Array) || bytes.length !== 16) {
    throw new TransactionReplacementApplicationError("random-unavailable");
  }
  return (
    "txra:" +
    Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")
  );
}

function activeUnavailable(
  attempt: TransactionReplacementAttempt,
): PrepareTransactionReplacementResult {
  return Object.freeze({
    outcome: "unavailable",
    reason:
      attempt.state === "submission-uncertain"
        ? "submission-uncertain"
        : "already-pending",
    activeAttempt: attempt,
  });
}

function observation(
  candidate: unknown,
  kind: "speed-up" | "cancel",
): Observation {
  const keys =
    kind === "cancel"
      ? [
          "chainId",
          "signer",
          "configFingerprint",
          "observedAtMs",
          "expiresAtMs",
          "originalReceipt",
          "latestNonce",
          "replacementLifecycle",
          "liveSameNonce",
          "market",
          "availableBalance",
          "additionalFee",
          "cancellationGasLimit",
        ]
      : [
          "chainId",
          "signer",
          "configFingerprint",
          "observedAtMs",
          "expiresAtMs",
          "originalReceipt",
          "latestNonce",
          "replacementLifecycle",
          "liveSameNonce",
          "market",
          "availableBalance",
          "additionalFee",
        ];
  const value = exact(candidate, keys);
  if (
    typeof value.chainId !== "string" ||
    !CHAIN.test(value.chainId) ||
    typeof value.signer !== "string" ||
    !ADDRESS.test(value.signer) ||
    typeof value.configFingerprint !== "string" ||
    !HASH.test(value.configFingerprint) ||
    !Number.isSafeInteger(value.observedAtMs) ||
    !Number.isSafeInteger(value.expiresAtMs)
  ) {
    throw new TransactionReplacementApplicationError("invalid-port-result");
  }
  return Object.freeze({
    chainId: value.chainId,
    signer: value.signer,
    configFingerprint: value.configFingerprint,
    observedAtMs: value.observedAtMs as number,
    expiresAtMs: value.expiresAtMs as number,
    originalReceipt: value.originalReceipt,
    latestNonce: value.latestNonce,
    replacementLifecycle: value.replacementLifecycle,
    liveSameNonce: value.liveSameNonce,
    market: value.market,
    availableBalance: value.availableBalance,
    additionalFee: value.additionalFee,
    ...(kind === "cancel" && {
      cancellationGasLimit: value.cancellationGasLimit,
    }),
  });
}

function mapDomainError(
  error: unknown,
): TransactionReplacementUnavailableReason {
  if (!(error instanceof Eip1559EnvelopeError))
    return "replacement-unavailable";
  if (error.code === "replacement-fees-unavailable")
    return "fee-market-unavailable";
  if (error.code === "cancellation-gas-unavailable")
    return "cancellation-gas-unavailable";
  if (error.code === "replacement-already-pending") return "already-pending";
  if (error.code === "replacement-submission-uncertain")
    return "submission-uncertain";
  if (error.code === "replacement-evidence-changed") return "evidence-changed";
  return "replacement-unavailable";
}

function canonicalCandidateEnvelopes(
  candidate: unknown,
  expected: readonly string[],
): readonly Eip1559Envelope[] {
  if (!Array.isArray(candidate) || candidate.length !== expected.length) {
    throw new TransactionReplacementApplicationError("invalid-port-result");
  }
  try {
    const sorted = candidate
      .map((value) => snapshotEip1559Envelope(value))
      .sort((left, right) => left.fingerprint.localeCompare(right.fingerprint));
    if (sorted.some((value, index) => value.fingerprint !== expected[index])) {
      throw new Error("candidate drift");
    }
    return Object.freeze(sorted);
  } catch {
    throw new TransactionReplacementApplicationError("invalid-port-result");
  }
}

/** Native pair analysis canonically orders the raw unsigned Keccak, not the
 * framed domain fingerprint used by the persisted review commitment. */
function nativeCandidateUnsignedTransactions(
  candidates: readonly Eip1559Envelope[],
): readonly Readonly<{ readonly unsignedSerialized: string }>[] {
  return Object.freeze(
    candidates
      .map((candidate) =>
        Object.freeze({ unsignedSerialized: candidate.unsignedSerialized }),
      )
      .sort((left, right) => {
        const leftHash = keccak256(left.unsignedSerialized);
        const rightHash = keccak256(right.unsignedSerialized);
        return leftHash < rightHash ? -1 : leftHash > rightHash ? 1 : 0;
      }),
  );
}

function nativeAuthority(
  candidate: unknown,
  lineage: TransactionReplacementLineage,
): TransactionReplacementNativeAuthority {
  const value = exact(candidate, ["signer", "chain", "configFingerprint"]);
  const signer = exact(value.signer, [
    "id",
    "type",
    "address",
    "vaultId",
    "derivationPath",
  ]);
  const chain = exact(value.chain, ["id", "name", "testnet"]);
  let account;
  try {
    account = createSecretAccount({
      type: signer.type as "seed" | "private-key",
      address: signer.address as string,
      vaultId: signer.vaultId as string,
      derivationPath: signer.derivationPath as string | null,
    });
  } catch {
    throw new TransactionReplacementApplicationError("invalid-port-result");
  }
  if (
    typeof signer.id !== "string" ||
    signer.id.length < 1 ||
    signer.id.length > 256 ||
    (signer.type !== "seed" && signer.type !== "private-key") ||
    typeof signer.address !== "string" ||
    !ADDRESS.test(signer.address) ||
    signer.address.toLowerCase() !== lineage.signerAddress.toLowerCase() ||
    account.id !== signer.id ||
    account.id !== lineage.signerAccountId ||
    typeof signer.vaultId !== "string" ||
    signer.vaultId.length < 1 ||
    signer.vaultId.length > 256 ||
    (signer.derivationPath !== null &&
      typeof signer.derivationPath !== "string") ||
    typeof chain.id !== "string" ||
    chain.id !== lineage.chainId ||
    typeof chain.name !== "string" ||
    chain.name.length < 1 ||
    chain.name.length > 128 ||
    typeof chain.testnet !== "boolean" ||
    typeof value.configFingerprint !== "string" ||
    value.configFingerprint !== lineage.configFingerprint
  ) {
    throw new TransactionReplacementApplicationError("invalid-port-result");
  }
  return Object.freeze({
    signer: Object.freeze({
      id: signer.id,
      type: signer.type,
      address: account.address,
      vaultId: account.vaultId,
      derivationPath: account.derivationPath,
    }),
    chain: Object.freeze({
      id: chain.id,
      name: chain.name,
      testnet: chain.testnet,
    }),
    configFingerprint: value.configFingerprint,
  });
}

async function currentNativeAuthority(
  authorityPort: TransactionReplacementAuthorityPort,
  lineage: TransactionReplacementLineage,
  signal?: AbortSignal,
): Promise<TransactionReplacementNativeAuthority> {
  return nativeAuthority(
    await boundedPortCall(signal, (portSignal) =>
      authorityPort.readReplacementAuthority({
        signerAccountId: lineage.signerAccountId,
        signerAddress: lineage.signerAddress,
        chainId: lineage.chainId,
        signal: portSignal,
      }),
    ),
    lineage,
  );
}

async function freshIntent(
  preflight: TransactionReplacementPreflightPort,
  lineage: TransactionReplacementLineage,
  kind: "speed-up" | "cancel",
  commitment?: TransactionReplacementAttempt,
  signal?: AbortSignal,
): Promise<
  | Readonly<FreshReplacementIntent>
  | Readonly<{ reason: TransactionReplacementUnavailableReason }>
> {
  const evidence = observation(
    await boundedPortCall(signal, (portSignal) =>
      preflight.observeReplacement({
        replacementKind: kind,
        lineage,
        ...(commitment === undefined
          ? {}
          : {
              observedAtMs: commitment.observedAt,
              expiresAtMs: commitment.expiresAt,
              excludingAttemptId: commitment.attemptId,
            }),
        signal: portSignal,
      }),
    ),
    kind,
  );
  if (evidence.originalReceipt !== null)
    return Object.freeze({
      reason:
        "original-receipt-observed" as TransactionReplacementUnavailableReason,
    });
  if (
    evidence.chainId !== lineage.chainId ||
    evidence.signer !== lineage.signerAddress ||
    evidence.configFingerprint !== lineage.configFingerprint
  ) {
    return Object.freeze({
      reason:
        "configuration-changed" as TransactionReplacementUnavailableReason,
    });
  }
  if (
    commitment !== undefined &&
    (evidence.observedAtMs !== commitment.observedAt ||
      evidence.expiresAtMs !== commitment.expiresAt)
  ) {
    return Object.freeze({
      reason: "evidence-changed" as TransactionReplacementUnavailableReason,
    });
  }
  let intentCandidates: unknown = evidence.liveSameNonce;
  let nativeCandidates: readonly Eip1559Envelope[] | undefined;
  if (commitment !== undefined) {
    let live: readonly Eip1559Envelope[];
    try {
      if (!Array.isArray(evidence.liveSameNonce)) throw new Error("invalid");
      live = Object.freeze(
        evidence.liveSameNonce
          .map((item) => snapshotEip1559Envelope(item))
          .sort((left, right) =>
            left.fingerprint.localeCompare(right.fingerprint),
          ),
      );
    } catch {
      throw new TransactionReplacementApplicationError("invalid-port-result");
    }
    const self = live.filter(
      (item) =>
        item.unsignedSerialized === commitment.replacement.unsignedSerialized,
    );
    if (self.length > 1) return Object.freeze({ reason: "evidence-changed" });
    const requiresSelf =
      commitment.state === "signed" ||
      commitment.state === "submitting" ||
      commitment.state === "submission-uncertain" ||
      commitment.state === "submitted";
    if (requiresSelf && self.length !== 1)
      return Object.freeze({ reason: "evidence-changed" });
    const external = live.filter(
      (item) =>
        item.unsignedSerialized !== commitment.replacement.unsignedSerialized,
    );
    try {
      canonicalCandidateEnvelopes(external, commitment.candidateFingerprints);
    } catch {
      return Object.freeze({ reason: "evidence-changed" });
    }
    intentCandidates = external;
    nativeCandidates = live;
  }
  try {
    const intent = createEip1559ReplacementIntent({
      kind,
      originalHash: lineage.originalHash as never,
      original: lineage.original,
      signer: lineage.signerAddress,
      configFingerprint: lineage.configFingerprint as never,
      observedAtMs: evidence.observedAtMs,
      expiresAtMs: evidence.expiresAtMs,
      originalReceipt: null,
      latestNonce: evidence.latestNonce,
      replacementLifecycle: evidence.replacementLifecycle,
      liveSameNonce: intentCandidates,
      market: evidence.market,
      additionalFee: evidence.additionalFee,
      ...(kind === "cancel" && {
        cancellationGasLimit: evidence.cancellationGasLimit,
      }),
    });
    if (
      typeof evidence.availableBalance !== "bigint" ||
      evidence.availableBalance < 0n ||
      evidence.availableBalance > (1n << 256n) - 1n
    ) {
      throw new TransactionReplacementApplicationError("invalid-port-result");
    }
    const additionalCost =
      intent.additionalFee.kind === "op-stack-l1-fee"
        ? intent.additionalFee.replacement.l1Fee
        : 0n;
    if (
      evidence.availableBalance <
      intent.envelope.maximumCost + additionalCost
    ) {
      return Object.freeze({
        reason: "insufficient-funds" as TransactionReplacementUnavailableReason,
      });
    }
    if (
      commitment === undefined &&
      canonicalCandidateEnvelopes(
        evidence.liveSameNonce,
        intent.candidateFingerprints,
      ).some(
        (candidate) =>
          candidate.unsignedSerialized === intent.envelope.unsignedSerialized,
      )
    ) {
      return Object.freeze({ reason: "replacement-collision" });
    }
    return Object.freeze({
      intent,
      candidateEnvelopes:
        nativeCandidates ??
        canonicalCandidateEnvelopes(
          evidence.liveSameNonce,
          intent.candidateFingerprints,
        ),
    });
  } catch (error) {
    if (
      error instanceof Eip1559EnvelopeError &&
      error.code === "original-nonce-advanced"
    ) {
      return Object.freeze({
        reason:
          "nonce-advanced-unconfirmed" as TransactionReplacementUnavailableReason,
      });
    }
    return Object.freeze({ reason: mapDomainError(error) });
  }
}

function isReady(
  value:
    | Readonly<FreshReplacementIntent>
    | Readonly<{ reason: TransactionReplacementUnavailableReason }>,
): value is Readonly<FreshReplacementIntent> {
  return "intent" in value;
}

async function closeReview(
  persistence: TransactionReplacementPersistencePort,
  attempt: TransactionReplacementAttempt,
  clock: () => number,
): Promise<TransactionReplacementAttempt> {
  return persistence.interruptAttempt({
    attemptId: attempt.attemptId,
    expectedUpdatedAt: attempt.updatedAt,
    updatedAt: later(clock, attempt.updatedAt),
  });
}

/**
 * Admits only an exact local original and saves a standalone pair review.
 * Preparation cannot sign, submit, or reuse a previous native commitment.
 */
export async function prepareTransactionReplacement(
  persistence: TransactionReplacementPersistencePort,
  authorityPort: TransactionReplacementAuthorityPort,
  preflight: TransactionReplacementPreflightPort,
  input: Readonly<{
    originalOperationId: unknown;
    replacementKind: "speed-up" | "cancel";
    randomBytes: (size: number) => Promise<Uint8Array>;
    nowMs?: () => number;
    signal?: AbortSignal;
  }>,
): Promise<PrepareTransactionReplacementResult> {
  const deadline = replacementDeadline(input.signal);
  try {
    const clock = input.nowMs ?? Date.now;
    const admittedAt = readNow(clock);
    let lineage: TransactionReplacementLineage;
    try {
      lineage = await persistence.admitLineage({
        originalOperationId: input.originalOperationId,
        createdAt: admittedAt,
      });
    } catch (error) {
      const code =
        error && typeof error === "object" && "code" in error
          ? (error as { code?: unknown }).code
          : undefined;
      return Object.freeze({
        outcome: "unavailable",
        reason:
          code === "original-not-found"
            ? "original-not-local"
            : code === "original-not-submitted"
              ? "original-not-submitted"
              : code === "original-not-type2"
                ? "original-not-type2"
                : "replacement-unavailable",
      });
    }
    const active = await persistence.readActiveAttempt(lineage.lineageId);
    if (active !== null) return activeUnavailable(active);
    await currentNativeAuthority(authorityPort, lineage, deadline.signal);
    const fresh = await freshIntent(
      preflight,
      lineage,
      input.replacementKind,
      undefined,
      deadline.signal,
    );
    if (!isReady(fresh))
      return Object.freeze({ outcome: "unavailable", reason: fresh.reason });
    // The reviewed attempt is admitted after—not before—the configured-RPC
    // observation, so persistence never records future evidence as old review.
    const createdAt = readNow(clock);
    if (createdAt >= fresh.intent.expiresAtMs) {
      return Object.freeze({
        outcome: "unavailable",
        reason: "evidence-expired",
      });
    }
    try {
      const attempt = await persistence.beginAttempt({
        attemptId: await newAttemptId(input.randomBytes),
        lineageId: lineage.lineageId,
        intent: fresh.intent,
        candidateUnsignedTransactions: fresh.candidateEnvelopes.map(
          (candidate) => candidate.unsignedSerialized,
        ),
        createdAt,
        updatedAt: createdAt,
      });
      return Object.freeze({
        outcome: "ready",
        lineage,
        attempt,
        intent: fresh.intent,
      });
    } catch (error) {
      const code =
        error && typeof error === "object" && "code" in error
          ? (error as { code?: unknown }).code
          : undefined;
      if (code === "active-replacement") {
        const current = await persistence.readActiveAttempt(lineage.lineageId);
        if (current !== null) return activeUnavailable(current);
      }
      return Object.freeze({
        outcome: "unavailable",
        reason:
          code === "lineage-resolved"
            ? "replacement-confirmed"
            : "replacement-unavailable",
      });
    }
  } finally {
    deadline.dispose();
  }
}

/**
 * Fresh evidence is compared against the stored immutable commitment before
 * native review. Drift closes the reviewing state and exposes no signed bytes.
 */
export async function reviewAndSignTransactionReplacement(
  persistence: TransactionReplacementPersistencePort,
  preflight: TransactionReplacementPreflightPort,
  authorityPort: TransactionReplacementAuthorityPort,
  nativeReview: TransactionReplacementNativeReviewPort,
  input: Readonly<{
    attemptId: unknown;
    nowMs?: () => number;
    signal?: AbortSignal;
  }>,
): Promise<SignTransactionReplacementResult> {
  const deadline = replacementDeadline(input.signal);
  try {
    const clock = input.nowMs ?? Date.now;
    const attempt = await persistence.readAttempt(input.attemptId);
    if (attempt === null)
      throw new TransactionReplacementApplicationError("invalid-port-result");
    if (attempt.state !== "reviewing") {
      return Object.freeze({
        outcome: "unavailable",
        reason: "already-pending",
        attempt,
      });
    }
    const lineage = await persistence.readLineage(attempt.lineageId);
    if (lineage === null)
      throw new TransactionReplacementApplicationError("invalid-port-result");
    const fresh = await freshIntent(
      preflight,
      lineage,
      attempt.replacementKind,
      attempt,
      deadline.signal,
    );
    if (
      !isReady(fresh) ||
      fresh.intent.fingerprint !== attempt.preflightFingerprint ||
      readNow(clock) >= attempt.expiresAt
    ) {
      const closed = await closeReview(persistence, attempt, clock);
      return Object.freeze({
        outcome: "unavailable",
        reason: !isReady(fresh)
          ? fresh.reason
          : readNow(clock) >= attempt.expiresAt
            ? "evidence-expired"
            : "evidence-changed",
        attempt: closed,
      });
    }
    let native: unknown;
    try {
      const authority = await currentNativeAuthority(
        authorityPort,
        lineage,
        deadline.signal,
      );
      native = await boundedPortCall(deadline.signal, (portSignal) =>
        nativeReview.reviewReplacement({
          attemptId: attempt.attemptId,
          replacementKind: attempt.replacementKind,
          semantics: "attempt-only",
          profile: "eip1559-replacement-type2-v1",
          originalHash: lineage.originalHash,
          originalRawTransaction: lineage.originalRawTransaction,
          signer: authority.signer,
          chain: authority.chain,
          replacementUnsignedTransaction:
            attempt.replacement.unsignedSerialized,
          candidateUnsignedTransactions: nativeCandidateUnsignedTransactions(
            fresh.candidateEnvelopes,
          ),
          intentFingerprint: attempt.preflightFingerprint,
          configFingerprint: attempt.configFingerprint,
          observedAtMs: attempt.observedAt,
          evidenceExpiresAtMs: attempt.expiresAt,
          additionalFee: fresh.intent.additionalFee,
          signal: portSignal,
        }),
      );
    } catch (error) {
      await closeReview(persistence, attempt, clock);
      throw error;
    }
    if (!native || typeof native !== "object" || Array.isArray(native)) {
      await closeReview(persistence, attempt, clock);
      throw new TransactionReplacementApplicationError("invalid-port-result");
    }
    const nativeOutcome = (native as { readonly outcome?: unknown }).outcome;
    if (nativeOutcome !== "signed") {
      const outcome = exact(native, ["outcome", "identity"]);
      if (
        outcome.identity !== attempt.attemptId ||
        (outcome.outcome !== "rejected" &&
          outcome.outcome !== "expired" &&
          outcome.outcome !== "interrupted")
      ) {
        throw new TransactionReplacementApplicationError("invalid-port-result");
      }
      return Object.freeze({
        outcome: outcome.outcome,
        attempt: await closeReview(persistence, attempt, clock),
      });
    }
    const signed = exact(native, [
      "outcome",
      "identity",
      "broadcastable",
      "rawTransaction",
    ]);
    if (
      signed.identity !== attempt.attemptId ||
      signed.broadcastable !== false ||
      typeof signed.rawTransaction !== "string" ||
      readNow(clock) >= attempt.expiresAt
    ) {
      await closeReview(persistence, attempt, clock);
      throw new TransactionReplacementApplicationError("invalid-port-result");
    }
    let transactionHash: string;
    try {
      const raw = signed.rawTransaction;
      const child = Transaction.from(raw);
      if (
        !/^0x02(?:[0-9a-f]{2})+$/u.test(raw) ||
        child.type !== 2 ||
        child.unsignedSerialized !== attempt.replacement.unsignedSerialized ||
        child.from?.toLowerCase() !== lineage.signerAddress.toLowerCase()
      ) {
        throw new Error("invalid signed replacement");
      }
      transactionHash = keccak256(raw);
    } catch {
      await closeReview(persistence, attempt, clock);
      throw new TransactionReplacementApplicationError("invalid-port-result");
    }
    const stored = await persistence.recordSignedAttempt({
      attemptId: attempt.attemptId,
      expectedUpdatedAt: attempt.updatedAt,
      rawTransaction: signed.rawTransaction,
      hash: transactionHash,
      updatedAt: later(clock, attempt.updatedAt),
    });
    return Object.freeze({ outcome: "signed", attempt: stored });
  } finally {
    deadline.dispose();
  }
}

function acceptedSubmission(
  candidate: unknown,
  attempt: TransactionReplacementAttempt,
): boolean {
  const result = exact(candidate, ["outcome", "transactionHash"]);
  return (
    result.outcome === "accepted" && result.transactionHash === attempt.hash
  );
}

/**
 * Final configured-RPC re-admission precedes submission. Any transport result
 * other than exact hash acceptance persists uncertainty rather than a claim of
 * nonce success, cancellation, or replacement failure.
 */
export async function submitTransactionReplacement(
  persistence: TransactionReplacementPersistencePort,
  preflight: TransactionReplacementPreflightPort,
  authorityPort: TransactionReplacementAuthorityPort,
  submission: TransactionReplacementSubmissionPort,
  input: Readonly<{
    attemptId: unknown;
    nowMs?: () => number;
    signal?: AbortSignal;
  }>,
): Promise<SubmitTransactionReplacementResult> {
  const deadline = replacementDeadline(input.signal);
  try {
    const clock = input.nowMs ?? Date.now;
    const attempt = await persistence.readAttempt(input.attemptId);
    if (attempt === null)
      throw new TransactionReplacementApplicationError("invalid-port-result");
    if (attempt.state !== "signed") {
      return Object.freeze({
        outcome: "unavailable",
        reason:
          attempt.state === "submission-uncertain"
            ? "submission-uncertain"
            : "already-pending",
        attempt,
      });
    }
    if (attempt.rawTransaction === null || attempt.hash === null)
      throw new TransactionReplacementApplicationError("invalid-port-result");
    const lineage = await persistence.readLineage(attempt.lineageId);
    if (lineage === null)
      throw new TransactionReplacementApplicationError("invalid-port-result");
    await currentNativeAuthority(authorityPort, lineage, deadline.signal);
    const fresh = await freshIntent(
      preflight,
      lineage,
      attempt.replacementKind,
      attempt,
      deadline.signal,
    );
    if (
      !isReady(fresh) ||
      fresh.intent.fingerprint !== attempt.preflightFingerprint ||
      readNow(clock) >= attempt.expiresAt
    ) {
      if (!isReady(fresh) && fresh.reason === "original-receipt-observed") {
        const resolution = await persistence.markSignedResolutionRequired({
          attemptId: attempt.attemptId,
          expectedUpdatedAt: attempt.updatedAt,
          updatedAt: later(clock, attempt.updatedAt),
        });
        return Object.freeze({
          outcome: "unavailable",
          reason: fresh.reason,
          attempt: resolution,
        });
      }
      return Object.freeze({
        outcome: "unavailable",
        reason: !isReady(fresh)
          ? fresh.reason
          : readNow(clock) >= attempt.expiresAt
            ? "evidence-expired"
            : "evidence-changed",
        attempt,
      });
    }
    const submitting = await persistence.beginSubmission({
      attemptId: attempt.attemptId,
      expectedUpdatedAt: attempt.updatedAt,
      updatedAt: later(clock, attempt.updatedAt),
    });
    try {
      const accepted = acceptedSubmission(
        await boundedPortCall(deadline.signal, (portSignal) =>
          submission.submitReplacement({
            attemptId: submitting.attemptId,
            chainId: lineage.chainId,
            configFingerprint: lineage.configFingerprint,
            rawTransaction: submitting.rawTransaction as string,
            transactionHash: submitting.hash as string,
            signal: portSignal,
          }),
        ),
        submitting,
      );
      if (!accepted) throw new Error("unconfirmed submission");
      const stored = await persistence.markSubmitted({
        attemptId: submitting.attemptId,
        expectedUpdatedAt: submitting.updatedAt,
        updatedAt: later(clock, submitting.updatedAt),
      });
      return Object.freeze({ outcome: "submitted", attempt: stored });
    } catch {
      const uncertain = await persistence.markSubmissionUncertain({
        attemptId: submitting.attemptId,
        expectedUpdatedAt: submitting.updatedAt,
        updatedAt: later(clock, submitting.updatedAt),
      });
      return Object.freeze({ outcome: "uncertain", attempt: uncertain });
    }
  } finally {
    deadline.dispose();
  }
}

async function retryConfigurationReason(
  preflight: TransactionReplacementPreflightPort,
  lineage: TransactionReplacementLineage,
  attempt: TransactionReplacementAttempt,
  signal?: AbortSignal,
): Promise<TransactionReplacementUnavailableReason | null> {
  const evidence = observation(
    await boundedPortCall(signal, (portSignal) =>
      preflight.observeReplacement({
        replacementKind: attempt.replacementKind,
        lineage,
        observedAtMs: attempt.observedAt,
        expiresAtMs: attempt.expiresAt,
        excludingAttemptId: attempt.attemptId,
        signal: portSignal,
      }),
    ),
    attempt.replacementKind,
  );
  if (evidence.originalReceipt !== null) return "original-receipt-observed";
  if (
    evidence.chainId !== lineage.chainId ||
    evidence.signer !== lineage.signerAddress ||
    evidence.configFingerprint !== lineage.configFingerprint
  ) {
    return "configuration-changed";
  }
  return null;
}

/**
 * User-invoked, one-time recovery only. It checks the exact child receipt and
 * configured RPC identity, then re-sends precisely the stored raw/hash; it
 * has no preflight rebuild or native-signing path.
 */
export async function retryUncertainTransactionReplacement(
  persistence: TransactionReplacementPersistencePort,
  preflight: TransactionReplacementPreflightPort,
  authorityPort: TransactionReplacementAuthorityPort,
  receiptPort: TransactionReplacementReceiptPort,
  submission: TransactionReplacementSubmissionPort,
  input: Readonly<{
    attemptId: unknown;
    nowMs?: () => number;
    signal?: AbortSignal;
  }>,
): Promise<SubmitTransactionReplacementResult> {
  const deadline = replacementDeadline(input.signal);
  try {
    const clock = input.nowMs ?? Date.now;
    const originalAttempt = await persistence.readAttempt(input.attemptId);
    if (originalAttempt === null)
      throw new TransactionReplacementApplicationError("invalid-port-result");
    if (originalAttempt.state !== "submission-uncertain") {
      return Object.freeze({
        outcome: "unavailable",
        reason: "already-pending",
        attempt: originalAttempt,
      });
    }
    const reconciliation = await reconcileTransactionReplacement(
      persistence,
      receiptPort,
      {
        attemptId: originalAttempt.attemptId,
        nowMs: clock,
        signal: deadline.signal,
      },
    );
    if (reconciliation.outcome !== "uncertain") {
      return Object.freeze({
        outcome: "unavailable",
        reason:
          reconciliation.outcome === "confirmed-success"
            ? "replacement-confirmed"
            : "already-pending",
        attempt: reconciliation.attempt,
      });
    }
    const attempt = reconciliation.attempt;
    if (attempt.rawTransaction === null || attempt.hash === null)
      throw new TransactionReplacementApplicationError("invalid-port-result");
    const lineage = await persistence.readLineage(attempt.lineageId);
    if (lineage === null)
      throw new TransactionReplacementApplicationError("invalid-port-result");
    await currentNativeAuthority(authorityPort, lineage, deadline.signal);
    const unavailable = await retryConfigurationReason(
      preflight,
      lineage,
      attempt,
      deadline.signal,
    );
    if (unavailable !== null)
      return Object.freeze({
        outcome: "unavailable",
        reason: unavailable,
        attempt,
      });
    let retrying: TransactionReplacementAttempt;
    try {
      retrying = await persistence.beginExactRetry({
        attemptId: attempt.attemptId,
        expectedUpdatedAt: attempt.updatedAt,
        updatedAt: later(clock, attempt.updatedAt),
      });
    } catch {
      const current = await persistence.readAttempt(attempt.attemptId);
      return Object.freeze({
        outcome: "unavailable",
        reason: "submission-uncertain",
        attempt: current ?? attempt,
      });
    }
    try {
      const accepted = acceptedSubmission(
        await boundedPortCall(deadline.signal, (portSignal) =>
          submission.submitReplacement({
            attemptId: retrying.attemptId,
            chainId: lineage.chainId,
            configFingerprint: lineage.configFingerprint,
            rawTransaction: retrying.rawTransaction as string,
            transactionHash: retrying.hash as string,
            signal: portSignal,
          }),
        ),
        retrying,
      );
      if (!accepted) throw new Error("unconfirmed retry");
      const submitted = await persistence.markSubmitted({
        attemptId: retrying.attemptId,
        expectedUpdatedAt: retrying.updatedAt,
        updatedAt: later(clock, retrying.updatedAt),
      });
      return Object.freeze({ outcome: "submitted", attempt: submitted });
    } catch {
      const uncertain = await persistence.markSubmissionUncertain({
        attemptId: retrying.attemptId,
        expectedUpdatedAt: retrying.updatedAt,
        updatedAt: later(clock, retrying.updatedAt),
      });
      return Object.freeze({ outcome: "uncertain", attempt: uncertain });
    }
  } finally {
    deadline.dispose();
  }
}

function parseReceipt(
  candidate: unknown,
): TransactionReplacementReceipt | null {
  if (candidate === null) return null;
  const value = exact(candidate, [
    "transactionHash",
    "blockHash",
    "blockNumber",
    "status",
  ]);
  if (
    typeof value.transactionHash !== "string" ||
    !HASH.test(value.transactionHash) ||
    typeof value.blockHash !== "string" ||
    !HASH.test(value.blockHash) ||
    typeof value.blockNumber !== "string" ||
    !QUANTITY.test(value.blockNumber) ||
    (value.status !== 0 && value.status !== 1)
  ) {
    throw new TransactionReplacementApplicationError("invalid-port-result");
  }
  return Object.freeze({
    transactionHash: value.transactionHash,
    blockHash: value.blockHash,
    blockNumber: value.blockNumber,
    status: value.status,
  });
}

function sameReceipt(
  left: TransactionReplacementReceipt,
  right: TransactionReplacementReceipt,
): boolean {
  return (
    left.transactionHash === right.transactionHash &&
    left.blockHash === right.blockHash &&
    left.blockNumber === right.blockNumber &&
    left.status === right.status
  );
}

function parseReceiptRecoveryEvidence(
  candidate: unknown,
  lineage: TransactionReplacementLineage,
):
  | Readonly<{ winner: "replacement"; receipt: TransactionReplacementReceipt }>
  | Readonly<{ winner: "original"; receipt: TransactionReplacementReceipt }>
  | null {
  const evidence = exact(candidate, [
    "initialAuthority",
    "firstReplacementReceipt",
    "firstOriginalReceipt",
    "finalAuthority",
    "finalReplacementReceipt",
    "finalOriginalReceipt",
  ]);
  for (const authority of [
    evidence.initialAuthority,
    evidence.finalAuthority,
  ]) {
    const value = exact(authority, ["chainId", "configFingerprint"]);
    if (
      value.chainId !== lineage.chainId ||
      value.configFingerprint !== lineage.configFingerprint
    ) {
      throw new TransactionReplacementApplicationError("invalid-port-result");
    }
  }
  const firstReplacement = parseReceipt(evidence.firstReplacementReceipt);
  const firstOriginal = parseReceipt(evidence.firstOriginalReceipt);
  const finalReplacement = parseReceipt(evidence.finalReplacementReceipt);
  const finalOriginal = parseReceipt(evidence.finalOriginalReceipt);
  // Settlement requires the same safe-canonical receipt in both reads. Any
  // appearance/disappearance or parent/child switch is reorg evidence, not a
  // durable conclusion.
  if (
    firstReplacement !== null &&
    finalReplacement !== null &&
    sameReceipt(firstReplacement, finalReplacement) &&
    firstOriginal === null &&
    finalOriginal === null
  ) {
    return Object.freeze({ winner: "replacement", receipt: finalReplacement });
  }
  if (
    firstOriginal !== null &&
    finalOriginal !== null &&
    sameReceipt(firstOriginal, finalOriginal) &&
    firstReplacement === null &&
    finalReplacement === null
  ) {
    return Object.freeze({ winner: "original", receipt: finalOriginal });
  }
  return null;
}

/** Exact receipt only: status 0 is receipted/reverted, never a success. */
export async function reconcileTransactionReplacement(
  persistence: TransactionReplacementPersistencePort,
  receiptPort: TransactionReplacementReceiptPort,
  input: Readonly<{
    attemptId: unknown;
    nowMs?: () => number;
    signal?: AbortSignal;
  }>,
): Promise<ReconcileTransactionReplacementResult> {
  const deadline = replacementDeadline(input.signal);
  try {
    const clock = input.nowMs ?? Date.now;
    const attempt = await persistence.readAttempt(input.attemptId);
    if (attempt === null)
      throw new TransactionReplacementApplicationError("invalid-port-result");
    if (attempt.state === "confirmed") {
      if (attempt.receipt === null)
        throw new TransactionReplacementApplicationError("invalid-port-result");
      return Object.freeze({
        outcome:
          attempt.receipt.status === 1
            ? "confirmed-success"
            : "receipted-reverted",
        attempt,
      });
    }
    if (attempt.state === "original-confirmed") {
      if (attempt.receipt === null)
        throw new TransactionReplacementApplicationError("invalid-port-result");
      return Object.freeze({ outcome: "original-confirmed", attempt });
    }
    if (
      attempt.state !== "submitted" &&
      attempt.state !== "submission-uncertain" &&
      attempt.state !== "signed-resolution-required"
    ) {
      return Object.freeze({ outcome: "pending", attempt });
    }
    if (attempt.hash === null)
      throw new TransactionReplacementApplicationError("invalid-port-result");
    const transactionHash = attempt.hash;
    const lineage = await persistence.readLineage(attempt.lineageId);
    if (lineage === null)
      throw new TransactionReplacementApplicationError("invalid-port-result");
    const evidence = parseReceiptRecoveryEvidence(
      await boundedPortCall(deadline.signal, (portSignal) =>
        receiptPort.getReplacementReceipt({
          chainId: lineage.chainId,
          configFingerprint: lineage.configFingerprint,
          replacementTransactionHash: transactionHash,
          originalTransactionHash: lineage.originalHash,
          signal: portSignal,
        }),
      ),
      lineage,
    );
    if (evidence === null) {
      return Object.freeze({
        outcome:
          attempt.state === "submission-uncertain" ? "uncertain" : "pending",
        attempt,
      });
    }
    if (
      evidence.winner === "replacement" &&
      evidence.receipt.transactionHash !== transactionHash
    )
      throw new TransactionReplacementApplicationError("invalid-port-result");
    if (
      evidence.winner === "original" &&
      evidence.receipt.transactionHash !== lineage.originalHash
    )
      throw new TransactionReplacementApplicationError("invalid-port-result");
    const stored =
      evidence.winner === "replacement"
        ? await persistence.recordReceipt({
            attemptId: attempt.attemptId,
            expectedUpdatedAt: attempt.updatedAt,
            updatedAt: later(clock, attempt.updatedAt),
            receipt: evidence.receipt,
          })
        : await persistence.recordOriginalReceipt({
            attemptId: attempt.attemptId,
            expectedUpdatedAt: attempt.updatedAt,
            updatedAt: later(clock, attempt.updatedAt),
            receipt: evidence.receipt,
          });
    return Object.freeze({
      outcome:
        evidence.winner === "original"
          ? "original-confirmed"
          : evidence.receipt.status === 1
            ? "confirmed-success"
            : "receipted-reverted",
      attempt: stored,
    });
  } finally {
    deadline.dispose();
  }
}

/**
 * A fee edit creates a fresh review commitment. It has no native signing or
 * broadcast seam, so callers must route it through a separate reviewed flow.
 */
export async function prepareTransactionFeeEditReview(
  preflight: TransactionFeeEditPreflightPort,
  input: Readonly<{
    original: Eip1559Envelope;
    fees: Eip1559FeeEditInput;
    signal?: AbortSignal;
  }>,
): Promise<TransactionFeeEditCommitment> {
  const deadline = replacementDeadline(input.signal);
  try {
    const rebuilt = exact(
      await boundedPortCall(deadline.signal, (portSignal) =>
        preflight.rebuildFeeEdit({
          original: input.original,
          signal: portSignal,
        }),
      ),
      ["original", "configFingerprint", "observedAtMs", "expiresAtMs"],
    );
    if (
      !rebuilt.original ||
      typeof rebuilt.original !== "object" ||
      (rebuilt.original as { readonly fingerprint?: unknown }).fingerprint !==
        input.original.fingerprint ||
      typeof rebuilt.configFingerprint !== "string" ||
      !HASH.test(rebuilt.configFingerprint) ||
      !Number.isSafeInteger(rebuilt.observedAtMs) ||
      !Number.isSafeInteger(rebuilt.expiresAtMs) ||
      (rebuilt.expiresAtMs as number) <= (rebuilt.observedAtMs as number) ||
      (rebuilt.expiresAtMs as number) - (rebuilt.observedAtMs as number) >
        60_000
    ) {
      throw new TransactionReplacementApplicationError("invalid-port-result");
    }
    const edited = editEip1559EnvelopeFees(input.original, input.fees);
    const preflightFingerprint = keccak256(
      toUtf8Bytes(
        [
          "wren.eip1559-fee-edit-review.v1",
          input.original.fingerprint,
          edited.fingerprint,
          rebuilt.configFingerprint,
          String(rebuilt.observedAtMs),
          String(rebuilt.expiresAtMs),
        ].join("\u0000"),
      ),
    );
    return Object.freeze({
      kind: "eip1559-fee-edit-review",
      semantics: "new-reviewed-commitment",
      original: input.original,
      edited,
      configFingerprint: rebuilt.configFingerprint,
      preflightFingerprint,
      observedAtMs: rebuilt.observedAtMs as number,
      expiresAtMs: rebuilt.expiresAtMs as number,
      broadcastable: false,
    });
  } finally {
    deadline.dispose();
  }
}
