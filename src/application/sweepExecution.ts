import type { SQLiteDatabase } from "expo-sqlite";

import {
  assertSweepEvidenceLive,
  assertSweepEvidenceStable,
  snapshotSweepEvidence,
  SweepError,
  type SweepCall,
  type SweepEvidence,
} from "../domain/sweep";
import type { ExactRawTransactionSubmissionPort } from "../ports/rawTransactionSubmission";
import {
  SweepOperationError,
  admitSweepReviewAndCall,
  readSweepOperation,
  type AdmitSweepOperationInput,
  type SweepOperationRecord,
} from "../adapters/sqlite/sweepOperations";
import {
  beginTransactionSubmission,
  interruptTransactionReview,
  markTransactionSubmissionUncertain,
  markTransactionSubmitted,
  readTransactionOperation,
  recordSignedTransaction,
  type BeginTransactionReviewInput,
  type TransactionOperation,
} from "../adapters/sqlite/transactionOperations";

const FINGERPRINT = /^0x[0-9a-f]{64}$/u;

/**
 * The only production Sweep entry stays literal-false until the runtime,
 * native review, and user-facing flow complete product qualification. The
 * admitted coordinator is test and qualification composition only; it is not
 * product authority.
 */
export const SWEEP_EXECUTION_ENABLED: boolean = false;

export type SweepExecutionOutcome =
  | "submitted"
  | "uncertain"
  | "rejected"
  | "expired"
  | "interrupted"
  | "changed"
  | "unavailable"
  | "already-admitted";

export interface SweepConfiguredRecheck {
  readonly evidence: unknown;
  readonly configFingerprint: string;
}

export interface SweepCallReviewPreparation {
  /** This must contain only the actual native/ERC-20 profile for this call. */
  readonly review: BeginTransactionReviewInput;
  /**
   * Fresh configured-RPC evidence presented to the purpose-built native Sweep
   * review. It is intentionally richer than the persisted aggregate snapshot:
   * native must be able to disclose the exact anchor, nonce, balance, code,
   * simulation, and fee facts that produced this one unsigned transaction.
   */
  readonly preflight: SweepNativeCallPreflight;
}

export interface SweepNativeCallPreflight {
  readonly kind: "sweep-call-preflight-v1";
  readonly evidenceFingerprint: `0x${string}`;
  readonly configFingerprint: `0x${string}`;
  readonly callIndex: number;
  readonly profile: "native-transfer-type2-v1" | "erc20-transfer-type2-v1";
  readonly anchor: Readonly<{
    readonly number: bigint;
    readonly hash: `0x${string}`;
  }>;
  readonly nonce: bigint;
  readonly nativeBalance: Readonly<{
    readonly anchored: bigint;
    readonly pending: bigint;
  }>;
  readonly code: Readonly<{
    readonly senderHash: `0x${string}`;
    readonly targetHash: `0x${string}`;
  }>;
  readonly token: Readonly<{
    readonly address: string;
    readonly balance: bigint;
    readonly decimals: number;
    /** A direct ERC-20 transfer spends no allowance. */
    readonly allowance: "not-applicable-direct-transfer";
  }> | null;
  readonly fee: Readonly<{
    readonly gasEstimate: bigint;
    readonly gasLimit: bigint;
    readonly maxFeePerGas: bigint;
    readonly maxPriorityFeePerGas: bigint;
    readonly executionMaximumFee: bigint;
    readonly l1Fee: bigint;
  }>;
  readonly simulation: Readonly<{
    readonly source: "eth-simulate-v1" | "eth-call-fallback";
    readonly blockNumber: bigint | null;
    readonly blockHash: `0x${string}` | null;
    readonly parentHash: `0x${string}` | null;
    readonly gasUsed: bigint | null;
    readonly succeeded: true;
    readonly returnData: `0x${string}`;
  }>;
  readonly unsignedTransaction: `0x02${string}`;
  readonly observedAtMs: number;
  readonly expiresAtMs: number;
}

export interface SweepNativeCallReviewRequest {
  readonly kind: "sweep-call-native-review";
  readonly sweepId: `sweep:${string}`;
  readonly callIndex: number;
  readonly callCount: number;
  /**
   * Opaque, native-created process-local continuation capability. JavaScript
   * never supplies prior-operation or receipt claims to native; a suffix is
   * reviewable only when native can resolve this exact same-session token.
   */
  readonly continuationSessionId: string | null;
  readonly call: SweepCall;
  readonly evidence: SweepEvidence;
  readonly preflight: SweepNativeCallPreflight;
  readonly review: TransactionOperation;
  readonly profile: SweepNativeCallPreflight["profile"];
  readonly signer: Readonly<{
    readonly id: TransactionOperation["signerId"];
    readonly address: string;
  }>;
  readonly chain: Readonly<{
    readonly id: SweepEvidence["chainId"];
    readonly configFingerprint: `0x${string}`;
  }>;
  readonly expiresAtMs: number;
  /** Native UI must disclose this before accepting this individual call. */
  readonly execution: "sequential-non-atomic";
  readonly nonAtomicWarning: true;
  /** Cancellation fences a late native completion from being authoritative. */
  readonly signal: AbortSignal;
}

/**
 * This is intentionally not a generic transaction signer. A native bridge
 * implementing it must independently bind the exact call, parent evidence,
 * preflight fingerprint, expiry, and reviewing operation id before signing.
 */
export interface SweepNativeCallReviewPort {
  reviewAndSign(input: SweepNativeCallReviewRequest): Promise<unknown>;
  /** Idempotently destroys one opaque native continuation; never locks vault. */
  clearSweepContinuation(continuationSessionId: string): void;
}

/**
 * Process-local mirror of native's opaque Sweep continuation registry. It is
 * intentionally not persisted: after lock, lifecycle cancellation, recovery,
 * or restart, a partial Sweep stops and remaining assets require a fresh
 * quote/review. Native is the authority that rebinds every token and prior
 * signed hash; this mirror only prevents the application from offering a
 * continuation after that native state is gone.
 */
export interface SweepNativeContinuationPort {
  continuationSessionId(
    input: Readonly<{
      readonly sweepId: `sweep:${string}`;
      readonly evidenceFingerprint: `0x${string}`;
      readonly configFingerprint: `0x${string}`;
      readonly callIndex: number;
    }>,
  ): string | null;
  recordSignedContinuation(
    input: Readonly<{
      readonly sweepId: `sweep:${string}`;
      readonly evidenceFingerprint: `0x${string}`;
      readonly configFingerprint: `0x${string}`;
      readonly callIndex: number;
      readonly callCount: number;
      readonly continuationSessionId: string | null;
    }>,
  ): void;
  /** Forgets one continuation and requests native to destroy the same token. */
  clearContinuation(continuationSessionId: string): void;
  /** Clears every in-process continuation after native session loss. */
  clearContinuations(): void;
}

export interface SweepExecutionDependencies {
  readonly nowMs: () => number;
  /** Caller lifecycle cancellation; it never authorizes an automatic retry. */
  readonly signal?: AbortSignal;
  /** One bounded deadline across quote, final check, review, and submission. */
  readonly timeoutMs?: number;
  /** Best-effort native UI cancellation on abort/background/deadline. */
  readonly cancelNativeReview?: () => void;
  /** Closes configured-RPC quote/final-check work on abort/background/deadline. */
  readonly cancelConfiguredRpc?: () => void;
  /** Rebuilds the aggregate configured-RPC quote without extending its TTL. */
  readonly quote: (input: {
    readonly evidence: SweepEvidence;
    readonly callIndex: number;
    readonly signal: AbortSignal;
  }) => Promise<SweepConfiguredRecheck>;
  /** Rechecks the exact call immediately before native review. */
  readonly finalCheck: (input: {
    readonly evidence: SweepEvidence;
    readonly callIndex: number;
    readonly signal: AbortSignal;
  }) => Promise<SweepConfiguredRecheck>;
  /** Prepares only the exact current call after the first configured-RPC quote. */
  readonly prepareReview: (input: {
    readonly sweepId: `sweep:${string}`;
    readonly evidence: SweepEvidence;
    readonly configFingerprint: `0x${string}`;
    readonly call: SweepCall;
    readonly signal: AbortSignal;
  }) => Promise<SweepCallReviewPreparation>;
  readonly nativeReview: SweepNativeCallReviewPort;
  /** Required fail-closed bridge to the process-local native session state. */
  readonly nativeContinuation: SweepNativeContinuationPort;
  /** Exact-purpose configured-RPC sender; never use a general RPC transport. */
  readonly submission: ExactRawTransactionSubmissionPort;
}

export interface ExecuteAdmittedSweepCallInput {
  readonly sweepId: string;
  readonly evidence: unknown;
  readonly configFingerprint: string;
  readonly callIndex: number;
}

export interface SubmitAdmittedSweepCallInput {
  readonly sweepId: string;
  readonly callIndex: number;
}

export interface SweepExecutionResult {
  readonly outcome: SweepExecutionOutcome;
  readonly sweep: SweepOperationRecord | null;
  /** This is always false: a successful prefix never starts its suffix. */
  readonly automaticallyContinue: false;
}

type NativeResult =
  | Readonly<{ readonly outcome: "rejected" | "expired" | "interrupted" }>
  | Readonly<{
      readonly outcome: "signed";
      readonly rawTransaction: string;
      readonly transactionHash: string;
      readonly continuationSessionId: string | null;
    }>;

const SWEEP_CONTINUATION_SESSION_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

class SweepLifecycleError extends Error {
  constructor() {
    super("Sweep lifecycle cancelled");
    this.name = "SweepLifecycleError";
  }
}

type SweepLifecycleDependencies = Pick<
  SweepExecutionDependencies,
  | "submission"
  | "signal"
  | "timeoutMs"
  | "cancelNativeReview"
  | "cancelConfiguredRpc"
> &
  Partial<Pick<SweepExecutionDependencies, "nativeContinuation">>;

function assertActive(signal: AbortSignal): void {
  if (signal.aborted) throw new SweepLifecycleError();
}

function cancelLifecycle(dependencies: SweepLifecycleDependencies): void {
  try {
    dependencies.cancelConfiguredRpc?.();
  } catch {
    // Cancellation cannot turn a late quote into signing evidence.
  }
  try {
    dependencies.submission.cancelPending();
  } catch {
    // Cancellation cannot change durable submission truth.
  }
  try {
    dependencies.cancelNativeReview?.();
  } catch {
    // A late native result is fenced independently of native cancellation.
  }
  clearNativeContinuations(dependencies);
}

async function awaitActive<T>(
  work: () => Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  assertActive(signal);
  let rejectAbort: ((reason: unknown) => void) | undefined;
  const aborted = new Promise<never>((_resolve, reject) => {
    rejectAbort = reject;
  });
  const onAbort = () => rejectAbort?.(new SweepLifecycleError());
  signal.addEventListener("abort", onAbort, { once: true });
  const promise = Promise.resolve().then(work);
  // A native/RPC/transport promise may settle after the lifecycle fence; make
  // that completion observed without allowing it to continue this flow.
  void promise.catch(() => undefined);
  try {
    const value = await Promise.race([promise, aborted]);
    assertActive(signal);
    return value;
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

async function withSweepDeadline<T>(
  dependencies: SweepLifecycleDependencies,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const timeoutMs = dependencies.timeoutMs ?? 30_000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 30_000)
    throw new SweepLifecycleError();
  if (dependencies.signal?.aborted) throw new SweepLifecycleError();
  const deadline = new AbortController();
  const abort = () => {
    if (!deadline.signal.aborted) deadline.abort();
    cancelLifecycle(dependencies);
  };
  dependencies.signal?.addEventListener("abort", abort, { once: true });
  const timeout = setTimeout(abort, timeoutMs);
  try {
    return await work(deadline.signal);
  } finally {
    clearTimeout(timeout);
    dependencies.signal?.removeEventListener("abort", abort);
  }
}

function now(dependencies: Pick<SweepExecutionDependencies, "nowMs">): number {
  let value: unknown;
  try {
    value = dependencies.nowMs();
  } catch {
    throw new Error("invalid clock");
  }
  if (!Number.isSafeInteger(value) || (value as number) <= 0)
    throw new Error("invalid clock");
  return value as number;
}

function next(
  dependencies: Pick<SweepExecutionDependencies, "nowMs">,
  previous: number,
): number {
  const value = now(dependencies);
  if (previous >= Number.MAX_SAFE_INTEGER) throw new Error("invalid clock");
  return Math.max(value, previous + 1);
}

function configFingerprint(value: unknown): `0x${string}` {
  if (typeof value !== "string" || !FINGERPRINT.test(value))
    throw new Error("invalid config");
  return value as `0x${string}`;
}

function index(value: unknown, evidence: SweepEvidence): number {
  if (
    !Number.isSafeInteger(value) ||
    (value as number) < 0 ||
    (value as number) >= evidence.calls.length
  ) {
    throw new Error("invalid call index");
  }
  return value as number;
}

function continuationSessionId(
  dependencies: Pick<SweepExecutionDependencies, "nativeContinuation">,
  input: Readonly<{
    readonly sweepId: `sweep:${string}`;
    readonly evidence: SweepEvidence;
    readonly configFingerprint: `0x${string}`;
    readonly callIndex: number;
  }>,
): string | null {
  if (input.callIndex === 0) return null;
  let candidate: unknown;
  try {
    candidate = dependencies.nativeContinuation.continuationSessionId({
      sweepId: input.sweepId,
      evidenceFingerprint: input.evidence.fingerprint,
      configFingerprint: input.configFingerprint,
      callIndex: input.callIndex,
    });
  } catch {
    return null;
  }
  return typeof candidate === "string" &&
    SWEEP_CONTINUATION_SESSION_ID.test(candidate)
    ? candidate
    : null;
}

function clearNativeContinuations(
  dependencies: Partial<Pick<SweepExecutionDependencies, "nativeContinuation">>,
): void {
  try {
    dependencies.nativeContinuation?.clearContinuations();
  } catch {
    // A missing mirror must fail closed; native is still the final authority.
  }
}

function clearNativeContinuation(
  dependencies: Pick<SweepExecutionDependencies, "nativeContinuation">,
  continuationSessionId: string | null,
): void {
  if (
    continuationSessionId === null ||
    !SWEEP_CONTINUATION_SESSION_ID.test(continuationSessionId)
  )
    return;
  try {
    dependencies.nativeContinuation.clearContinuation(continuationSessionId);
  } catch {
    // The native registry is independently expiring and idempotent.
  }
}

function sameSweep(
  stored: SweepOperationRecord,
  evidence: SweepEvidence,
  expectedConfig: `0x${string}`,
): boolean {
  return (
    stored.evidence.fingerprint === evidence.fingerprint &&
    stored.configFingerprint === expectedConfig
  );
}

function result(
  outcome: SweepExecutionOutcome,
  sweep: SweepOperationRecord | null,
): SweepExecutionResult {
  return Object.freeze({ outcome, sweep, automaticallyContinue: false });
}

function submissionAuthorityMatches(
  submission: ExactRawTransactionSubmissionPort,
  evidence: SweepEvidence,
  expectedConfig: `0x${string}`,
): boolean {
  try {
    return (
      submission.getChainId() === evidence.chainId &&
      submission.getConfigFingerprint() === expectedConfig
    );
  } catch {
    return false;
  }
}

function stableRecheck(
  expected: SweepEvidence,
  candidate: SweepConfiguredRecheck,
  expectedConfig: `0x${string}`,
  at: number,
): SweepEvidence {
  if (!candidate || typeof candidate !== "object") throw new Error("quote");
  if (configFingerprint(candidate.configFingerprint) !== expectedConfig)
    throw new Error("configuration changed");
  const current = assertSweepEvidenceStable(expected, candidate.evidence);
  return assertSweepEvidenceLive(current, at);
}

function exactNativeResult(
  candidate: unknown,
  request: SweepNativeCallReviewRequest,
  at: number,
): NativeResult {
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate))
    throw new Error("native result");
  const expected = ["outcome", "identity"] as const;
  const signedExpected = [
    "outcome",
    "identity",
    "operationId",
    "rawTransaction",
    "transactionHash",
    "evidenceFingerprint",
    "evidenceExpiresAtMs",
    "profile",
    "unsignedTransaction",
    "callIndex",
    "callCount",
    "continuationSessionId",
    "configFingerprint",
    "broadcastable",
  ] as const;
  const ownKeys = Reflect.ownKeys(candidate);
  const outcome = Object.getOwnPropertyDescriptor(candidate, "outcome")?.value;
  const keys = outcome === "signed" ? signedExpected : expected;
  if (
    ownKeys.length !== keys.length ||
    ownKeys.some(
      (key) => typeof key !== "string" || !keys.includes(key as never),
    )
  ) {
    throw new Error("native result");
  }
  const record = Object.create(null) as Record<string, unknown>;
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(candidate, key);
    if (!descriptor?.enumerable || !("value" in descriptor))
      throw new Error("native result");
    record[key] = descriptor.value;
  }
  if (record.identity !== request.review.operationId)
    throw new Error("native result");
  if (
    record.outcome === "rejected" ||
    record.outcome === "expired" ||
    record.outcome === "interrupted"
  ) {
    return Object.freeze({ outcome: record.outcome });
  }
  if (
    record.outcome !== "signed" ||
    record.operationId !== request.review.operationId ||
    record.evidenceFingerprint !== request.evidence.fingerprint ||
    record.evidenceExpiresAtMs !== request.evidence.expiresAtMs ||
    record.profile !== request.profile ||
    record.unsignedTransaction !== request.review.unsignedTransaction ||
    record.callIndex !== request.callIndex ||
    record.callCount !== request.callCount ||
    record.configFingerprint !== request.chain.configFingerprint ||
    record.broadcastable !== false ||
    typeof record.rawTransaction !== "string" ||
    typeof record.transactionHash !== "string" ||
    (request.callIndex === 0
      ? request.continuationSessionId !== null
      : typeof request.continuationSessionId !== "string" ||
        !SWEEP_CONTINUATION_SESSION_ID.test(request.continuationSessionId)) ||
    (request.callIndex + 1 < request.callCount
      ? typeof record.continuationSessionId !== "string" ||
        !SWEEP_CONTINUATION_SESSION_ID.test(record.continuationSessionId)
      : record.continuationSessionId !== null) ||
    at >= request.evidence.expiresAtMs
  ) {
    throw new Error("native result");
  }
  const continuationSessionId =
    typeof record.continuationSessionId === "string"
      ? record.continuationSessionId
      : null;
  return Object.freeze({
    outcome: "signed",
    rawTransaction: record.rawTransaction,
    transactionHash: record.transactionHash,
    continuationSessionId,
  });
}

function assertPreparedPreflight(
  prepared: SweepCallReviewPreparation,
  evidence: SweepEvidence,
  callIndex: number,
  expectedConfig: `0x${string}`,
): void {
  const preflight = prepared.preflight;
  const review = prepared.review;
  const call = evidence.calls[callIndex];
  const expectedProfile =
    call?.kind === "erc20-transfer"
      ? "erc20-transfer-type2-v1"
      : "native-transfer-type2-v1";
  if (
    !call ||
    !preflight ||
    typeof preflight !== "object" ||
    preflight.kind !== "sweep-call-preflight-v1" ||
    preflight.evidenceFingerprint !== evidence.fingerprint ||
    preflight.configFingerprint !== expectedConfig ||
    preflight.callIndex !== callIndex ||
    preflight.profile !== expectedProfile ||
    preflight.profile !== review.profile ||
    preflight.unsignedTransaction !== review.unsignedTransaction ||
    preflight.expiresAtMs !== evidence.expiresAtMs ||
    preflight.observedAtMs !== evidence.observedAtMs ||
    preflight.nonce < 0n ||
    preflight.fee.executionMaximumFee + preflight.fee.l1Fee !==
      evidence.fees[callIndex]?.maximumFee ||
    (preflight.token === null) !== (call.kind === "native-transfer") ||
    (preflight.token !== null &&
      (preflight.token.address !== call.to ||
        preflight.token.balance !== evidence.tokens[callIndex]?.balance ||
        preflight.token.allowance !== "not-applicable-direct-transfer"))
  ) {
    throw new Error("invalid Sweep native preflight");
  }
}

async function latestSweep(
  database: SQLiteDatabase,
  sweepId: string,
): Promise<SweepOperationRecord | null> {
  try {
    return await readSweepOperation(database, sweepId);
  } catch {
    return null;
  }
}

async function interrupt(
  database: SQLiteDatabase,
  operation: TransactionOperation,
  dependencies: SweepExecutionDependencies,
): Promise<void> {
  if (operation.state !== "reviewing") return;
  try {
    await interruptTransactionReview(database, {
      operationId: operation.operationId,
      expectedUpdatedAt: operation.updatedAt,
      updatedAt: next(dependencies, operation.updatedAt),
    });
  } catch {
    // The durable reviewing row is safer than pretending a late native result
    // was settled. Restart recovery converts it to interrupted.
  }
}

/**
 * Explicitly sends a single already-signed call. It is used only after a
 * crash between signing and submission; uncertain calls are never resent.
 */
type SweepSubmitDependencies = Pick<
  SweepExecutionDependencies,
  | "nowMs"
  | "submission"
  | "signal"
  | "timeoutMs"
  | "cancelNativeReview"
  | "cancelConfiguredRpc"
> &
  Partial<Pick<SweepExecutionDependencies, "nativeContinuation">>;

async function submitAdmittedSweepCallWithinDeadline(
  database: SQLiteDatabase,
  input: SubmitAdmittedSweepCallInput,
  dependencies: SweepSubmitDependencies,
  signal: AbortSignal,
): Promise<SweepExecutionResult> {
  assertActive(signal);
  const sweep = await latestSweep(database, input.sweepId);
  assertActive(signal);
  if (!sweep) return result("unavailable", null);
  let callIndex: number;
  try {
    callIndex = index(input.callIndex, sweep.evidence);
  } catch {
    return result("unavailable", sweep);
  }
  const call = sweep.calls[callIndex];
  if (!call || call.state !== "signed" || call.transactionHash === null)
    return result("already-admitted", sweep);
  if (
    !submissionAuthorityMatches(
      dependencies.submission,
      sweep.evidence,
      sweep.configFingerprint,
    )
  )
    return result("changed", sweep);
  const operation = await readTransactionOperation(database, call.operationId);
  assertActive(signal);
  if (
    !operation ||
    operation.state !== "signed" ||
    operation.hash !== call.transactionHash ||
    operation.rawTransaction === null
  ) {
    return result("unavailable", await latestSweep(database, input.sweepId));
  }
  let submitting: TransactionOperation;
  try {
    submitting = await beginTransactionSubmission(database, {
      operationId: operation.operationId,
      expectedState: "signed",
      expectedUpdatedAt: operation.updatedAt,
      updatedAt: next(dependencies, operation.updatedAt),
    });
  } catch {
    return result(
      "already-admitted",
      await latestSweep(database, input.sweepId),
    );
  }
  try {
    const submitted = await awaitActive(
      () =>
        dependencies.submission.submitExact({
          rawTransaction: submitting.rawTransaction!,
          expectedHash: submitting.hash!,
        }),
      signal,
    );
    if (submitted.transactionHash !== submitting.hash) throw new Error("hash");
    assertActive(signal);
    await markTransactionSubmitted(database, {
      operationId: submitting.operationId,
      expectedUpdatedAt: submitting.updatedAt,
      updatedAt: next(dependencies, submitting.updatedAt),
    });
    return result("submitted", await latestSweep(database, input.sweepId));
  } catch {
    // A submission/persistence uncertainty cannot carry native authority into
    // a suffix. Exact-hash receipt recovery remains available, but any later
    // remaining assets require a fresh Sweep review.
    clearNativeContinuations(dependencies);
    try {
      await markTransactionSubmissionUncertain(database, {
        operationId: submitting.operationId,
        expectedUpdatedAt: submitting.updatedAt,
        updatedAt: next(dependencies, submitting.updatedAt),
      });
    } catch {
      // The submitting state itself is conservatively reconciliation-only.
    }
    return result("uncertain", await latestSweep(database, input.sweepId));
  }
}

export async function submitAdmittedSweepCall(
  database: SQLiteDatabase,
  input: SubmitAdmittedSweepCallInput,
  dependencies: SweepSubmitDependencies,
): Promise<SweepExecutionResult> {
  try {
    return await withSweepDeadline(dependencies, (signal) =>
      submitAdmittedSweepCallWithinDeadline(
        database,
        input,
        dependencies,
        signal,
      ),
    );
  } catch {
    return result("unavailable", null);
  }
}

/**
 * Admitted-only coordinator: it advances at most one call. The next call can
 * be started only by a new explicit user action after an exact prior receipt.
 */
async function executeAdmittedSweepCallWithinDeadline(
  database: SQLiteDatabase,
  input: ExecuteAdmittedSweepCallInput,
  dependencies: SweepExecutionDependencies,
  signal: AbortSignal,
): Promise<SweepExecutionResult> {
  let evidence: SweepEvidence;
  let expectedConfig: `0x${string}`;
  let callIndex: number;
  try {
    assertActive(signal);
    evidence = assertSweepEvidenceLive(
      snapshotSweepEvidence(input.evidence),
      now(dependencies),
    );
    expectedConfig = configFingerprint(input.configFingerprint);
    callIndex = index(input.callIndex, evidence);
  } catch {
    return result("unavailable", null);
  }
  const existing = await latestSweep(database, input.sweepId);
  assertActive(signal);
  if (existing) {
    if (!sameSweep(existing, evidence, expectedConfig))
      return result("changed", existing);
    if (existing.calls[callIndex]) return result("already-admitted", existing);
  }
  // SQLite establishes configured-RPC receipt truth, while native establishes
  // only same-process signed-call continuity. A persisted successful prefix is
  // deliberately insufficient after the native session is gone: a new Sweep
  // quote/review must represent the remaining assets instead.
  if (callIndex > 0 && !existing) return result("unavailable", null);
  const nativeContinuationSessionId = continuationSessionId(dependencies, {
    sweepId: existing?.sweepId ?? (input.sweepId as `sweep:${string}`),
    evidence,
    configFingerprint: expectedConfig,
    callIndex,
  });
  if (callIndex > 0 && nativeContinuationSessionId === null)
    return result("unavailable", existing);
  if (
    !submissionAuthorityMatches(
      dependencies.submission,
      evidence,
      expectedConfig,
    )
  )
    return result("changed", existing);

  try {
    const quote = await awaitActive(
      () => dependencies.quote({ evidence, callIndex, signal }),
      signal,
    );
    stableRecheck(evidence, quote, expectedConfig, now(dependencies));
    const call = evidence.calls[callIndex];
    if (!call) return result("unavailable", existing);
    const prepared = await awaitActive(
      () =>
        dependencies.prepareReview({
          sweepId: input.sweepId as `sweep:${string}`,
          evidence,
          configFingerprint: expectedConfig,
          call,
          signal,
        }),
      signal,
    );
    if (!prepared || typeof prepared !== "object") throw new Error("review");
    assertPreparedPreflight(prepared, evidence, callIndex, expectedConfig);
    const final = await awaitActive(
      () => dependencies.finalCheck({ evidence, callIndex, signal }),
      signal,
    );
    stableRecheck(evidence, final, expectedConfig, now(dependencies));
    if (
      !submissionAuthorityMatches(
        dependencies.submission,
        evidence,
        expectedConfig,
      )
    )
      return result("changed", existing);

    const admitted = await admitSweepReviewAndCall(database, {
      operation: {
        sweepId: input.sweepId,
        evidence,
        configFingerprint: expectedConfig,
        createdAt: existing?.createdAt ?? prepared.review.createdAt,
      } satisfies AdmitSweepOperationInput,
      review: prepared.review,
      callIndex,
    });
    const request: SweepNativeCallReviewRequest = Object.freeze({
      kind: "sweep-call-native-review",
      sweepId: admitted.sweep.sweepId,
      callIndex,
      callCount: admitted.sweep.evidence.calls.length,
      continuationSessionId: nativeContinuationSessionId,
      call,
      evidence: admitted.sweep.evidence,
      preflight: prepared.preflight,
      review: admitted.review,
      profile: prepared.preflight.profile,
      signer: Object.freeze({
        id: admitted.review.signerId,
        address: admitted.review.signerAddress,
      }),
      chain: Object.freeze({
        id: admitted.sweep.evidence.chainId,
        configFingerprint: admitted.sweep.configFingerprint,
      }),
      expiresAtMs: admitted.sweep.evidence.expiresAtMs,
      execution: "sequential-non-atomic",
      nonAtomicWarning: true,
      signal,
    });
    let native: NativeResult;
    try {
      assertActive(signal);
      native = exactNativeResult(
        await awaitActive(
          () => dependencies.nativeReview.reviewAndSign(request),
          signal,
        ),
        request,
        now(dependencies),
      );
    } catch {
      clearNativeContinuation(dependencies, request.continuationSessionId);
      clearNativeContinuations(dependencies);
      await interrupt(database, admitted.review, dependencies);
      return result("unavailable", await latestSweep(database, input.sweepId));
    }
    if (native.outcome !== "signed") {
      clearNativeContinuation(dependencies, request.continuationSessionId);
      clearNativeContinuations(dependencies);
      await interrupt(database, admitted.review, dependencies);
      return result(native.outcome, await latestSweep(database, input.sweepId));
    }
    let signed: TransactionOperation;
    try {
      signed = await recordSignedTransaction(database, {
        operationId: admitted.review.operationId,
        expectedUpdatedAt: admitted.review.updatedAt,
        rawTransaction: native.rawTransaction,
        hash: native.transactionHash,
        updatedAt: next(dependencies, admitted.review.updatedAt),
      });
      assertActive(signal);
    } catch {
      clearNativeContinuation(dependencies, native.continuationSessionId);
      clearNativeContinuations(dependencies);
      return result("unavailable", await latestSweep(database, input.sweepId));
    }
    if (signed.hash !== native.transactionHash || signed.state !== "signed") {
      clearNativeContinuation(dependencies, native.continuationSessionId);
      clearNativeContinuations(dependencies);
      return result("unavailable", await latestSweep(database, input.sweepId));
    }
    try {
      dependencies.nativeContinuation.recordSignedContinuation({
        sweepId: admitted.sweep.sweepId,
        evidenceFingerprint: admitted.sweep.evidence.fingerprint,
        configFingerprint: admitted.sweep.configFingerprint,
        callIndex,
        callCount: admitted.sweep.evidence.calls.length,
        continuationSessionId: native.continuationSessionId,
      });
    } catch {
      // The signed call can still be submitted exactly once, but no suffix is
      // offered if the process-local continuation mirror cannot retain it.
      clearNativeContinuation(dependencies, native.continuationSessionId);
      clearNativeContinuations(dependencies);
    }
    return submitAdmittedSweepCallWithinDeadline(
      database,
      { sweepId: input.sweepId, callIndex },
      dependencies,
      signal,
    );
  } catch (error) {
    clearNativeContinuations(dependencies);
    if (error instanceof SweepError && error.code === "changed")
      return result("changed", await latestSweep(database, input.sweepId));
    if (error instanceof SweepOperationError && error.code === "changed")
      return result("changed", await latestSweep(database, input.sweepId));
    return result("unavailable", await latestSweep(database, input.sweepId));
  }
}

/**
 * Qualification/test-only implementation. Runtime callers must enter through
 * executeProductionSweepCall, whose literal-false gate precedes every DB,
 * configured-RPC, native-review, and submission dependency access.
 */
export async function executeAdmittedSweepCall(
  database: SQLiteDatabase,
  input: ExecuteAdmittedSweepCallInput,
  dependencies: SweepExecutionDependencies,
): Promise<SweepExecutionResult> {
  try {
    return await withSweepDeadline(dependencies, (signal) =>
      executeAdmittedSweepCallWithinDeadline(
        database,
        input,
        dependencies,
        signal,
      ),
    );
  } catch {
    return result("unavailable", null);
  }
}

/** Literal-false public entrypoint until the complete Sweep product is qualified. */
export async function executeProductionSweepCall(
  database: SQLiteDatabase,
  input: ExecuteAdmittedSweepCallInput,
  dependencies: SweepExecutionDependencies,
): Promise<SweepExecutionResult> {
  if (SWEEP_EXECUTION_ENABLED !== true) return result("unavailable", null);
  return executeAdmittedSweepCall(database, input, dependencies);
}
