import type { SQLiteDatabase } from "expo-sqlite";
import { assessOutboundAddresses } from "./addressSafety";

import {
  beginTransactionReview,
  consumeTransactionReviewForFeeEdit,
  interruptTransactionReview,
  readTransactionOperation,
  recordSignedTransaction,
  type TransactionOperation,
} from "../adapters/sqlite/transactionOperations";
import {
  createNativeTransferSigningRequest,
  type NativeTransferSigningAuthorization,
  type NativeTransferSigningRequest,
} from "../domain/nativeTransferExecution";
import type { RpcPort } from "../ports/rpc";
import type { NativeTransferSigningFlowPort } from "../ports/vault";
import {
  buildNativeTransferFeeEditPreflight,
  buildNativeTransferPreflight,
  type NativeTransferPreflightRequest,
} from "./nativeTransferPreflight";
import {
  revalidateEip1559FeeEditPreparation,
  type Eip1559FeeEditPreparation,
} from "../domain/eip1559FeeEdit";

const OPERATION_RANDOM_BYTES = 16;
const SIGNED_RESULT_KEYS = Object.freeze([
  "outcome",
  "phase",
  "broadcastable",
  "operationId",
  "identity",
  "rawTransaction",
  "transactionHash",
  "preflightFingerprint",
  "evidenceExpiresAtMs",
]);
const TERMINAL_RESULT_KEYS = Object.freeze(["outcome", "identity"]);
const activeOperationIds = new Set<string>();
const EXECUTION_TIMEOUT_MS = 30_000;

export type NativeTransferExecutionAuthorityErrorCode =
  | "secure-random-unavailable"
  | "invalid-clock"
  | "invalid-native-result"
  | "operation-collision"
  | "fee-edit-invalid"
  | "invalid-options"
  | "preparation-timeout"
  | "review-expired"
  | "unavailable";

export class NativeTransferExecutionAuthorityError extends Error {
  constructor(readonly code: NativeTransferExecutionAuthorityErrorCode) {
    super(`Native transfer execution failed: ${code}`);
    this.name = "NativeTransferExecutionAuthorityError";
  }
}

// React Native's AbortController does not retain abort reasons.
const executionAbortReasons = new WeakMap<
  AbortSignal,
  NativeTransferExecutionAuthorityError
>();

export interface NativeTransferExecutionOptions {
  /** Must return bytes from a platform cryptographically secure generator. */
  readonly randomBytes: (length: number) => Promise<Uint8Array>;
  readonly nowMs?: () => number;
  /** A transport-owned live-authority fence immediately before native signing. */
  readonly beforeNativeSigning?: (nonce: string) => Promise<void>;
  readonly signal?: AbortSignal;
  /** Explicit caller deadline covers the whole operation; default review uses evidence expiry. */
  readonly timeoutMs?: number;
}

function assertExecutionActive(signal: AbortSignal): void {
  if (signal.aborted) {
    throw (
      executionAbortReasons.get(signal) ??
      new NativeTransferExecutionAuthorityError("unavailable")
    );
  }
}

function executionLifecycle(options: NativeTransferExecutionOptions): Readonly<{
  signal: AbortSignal;
  enterReview: (expiresAtMs: number) => void;
  dispose: () => void;
}> {
  const timeoutMs = options.timeoutMs ?? EXECUTION_TIMEOUT_MS;
  if (
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs <= 0 ||
    timeoutMs > EXECUTION_TIMEOUT_MS
  ) {
    throw new NativeTransferExecutionAuthorityError("invalid-options");
  }
  const deadline = new AbortController();
  const abort = (reason: NativeTransferExecutionAuthorityError) => {
    if (deadline.signal.aborted) return;
    executionAbortReasons.set(deadline.signal, reason);
    deadline.abort();
  };
  const relay = () => deadline.abort();
  options.signal?.addEventListener("abort", relay, { once: true });
  if (options.signal?.aborted) deadline.abort();
  let timer = setTimeout(
    () =>
      abort(
        new NativeTransferExecutionAuthorityError(
          options.timeoutMs === undefined
            ? "preparation-timeout"
            : "unavailable",
        ),
      ),
    timeoutMs,
  );
  return Object.freeze({
    signal: deadline.signal,
    enterReview: (expiresAtMs: number) => {
      assertExecutionActive(deadline.signal);
      // Explicit caller limits remain whole-operation cancellation fences.
      if (options.timeoutMs !== undefined) return;
      const remaining = expiresAtMs - readTime(options.nowMs ?? Date.now);
      if (!Number.isSafeInteger(remaining) || remaining <= 0) {
        throw new NativeTransferExecutionAuthorityError("review-expired");
      }
      clearTimeout(timer);
      // Native review expires on its own evidence clock. The extra second
      // permits its unsigned expiry result to return; stale signatures remain rejected.
      timer = setTimeout(
        () =>
          abort(new NativeTransferExecutionAuthorityError("review-expired")),
        Math.min(60_000, remaining) + 1_000,
      );
    },
    dispose: () => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", relay);
    },
  });
}

function bindRpcCancellation(rpc: RpcPort, signal: AbortSignal): () => void {
  const cancel = () => {
    try {
      rpc.cancelPending();
    } catch {
      /* The abort fence remains authoritative. */
    }
  };
  signal.addEventListener("abort", cancel, { once: true });
  if (signal.aborted) cancel();
  return () => signal.removeEventListener("abort", cancel);
}

async function awaitNativeResult<T>(
  work: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  assertExecutionActive(signal);
  let rejectAbort: ((reason: unknown) => void) | undefined;
  const aborted = new Promise<never>((_resolve, reject) => {
    rejectAbort = reject;
  });
  const cancel = () =>
    rejectAbort?.(
      executionAbortReasons.get(signal) ??
        new NativeTransferExecutionAuthorityError("unavailable"),
    );
  signal.addEventListener("abort", cancel, { once: true });
  void work.catch(() => undefined);
  try {
    return await Promise.race([work, aborted]);
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}

function readTime(nowMs: () => number): number {
  let value: number;
  try {
    value = nowMs();
  } catch {
    throw new NativeTransferExecutionAuthorityError("invalid-clock");
  }
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new NativeTransferExecutionAuthorityError("invalid-clock");
  }
  return value;
}

function terminalTime(
  nowMs: () => number,
  previous: number,
): Readonly<{ observedAt: number | null; updatedAt: number }> {
  if (!Number.isSafeInteger(previous) || previous <= 0) {
    throw new NativeTransferExecutionAuthorityError("invalid-clock");
  }
  const minimum = previous + 1;
  if (!Number.isSafeInteger(minimum)) {
    throw new NativeTransferExecutionAuthorityError("invalid-clock");
  }
  try {
    const observedAt = nowMs();
    if (!Number.isSafeInteger(observedAt) || observedAt <= 0) {
      return Object.freeze({ observedAt: null, updatedAt: minimum });
    }
    return Object.freeze({
      observedAt,
      updatedAt: Math.max(observedAt, minimum),
    });
  } catch {
    return Object.freeze({ observedAt: null, updatedAt: minimum });
  }
}

async function createOperationId(
  randomBytes: (length: number) => Promise<Uint8Array>,
): Promise<`txop:${string}`> {
  let bytes: Uint8Array;
  try {
    bytes = await randomBytes(OPERATION_RANDOM_BYTES);
  } catch {
    throw new NativeTransferExecutionAuthorityError(
      "secure-random-unavailable",
    );
  }
  if (
    !(bytes instanceof Uint8Array) ||
    bytes.length !== OPERATION_RANDOM_BYTES
  ) {
    throw new NativeTransferExecutionAuthorityError(
      "secure-random-unavailable",
    );
  }
  let hex = "";
  for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
  return `txop:${hex}`;
}

function exactDataRecord(
  candidate: unknown,
  keys: readonly string[],
): Record<string, unknown> {
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
    throw new NativeTransferExecutionAuthorityError("invalid-native-result");
  }
  try {
    const prototype = Object.getPrototypeOf(candidate);
    const ownKeys = Reflect.ownKeys(candidate);
    if (
      (prototype !== Object.prototype && prototype !== null) ||
      ownKeys.length !== keys.length ||
      ownKeys.some((key) => typeof key !== "string" || !keys.includes(key))
    ) {
      throw new NativeTransferExecutionAuthorityError("invalid-native-result");
    }
    const record: Record<string, unknown> = Object.create(null) as Record<
      string,
      unknown
    >;
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(candidate, key);
      if (!descriptor?.enumerable || !("value" in descriptor)) {
        throw new NativeTransferExecutionAuthorityError(
          "invalid-native-result",
        );
      }
      record[key] = descriptor.value;
    }
    return record;
  } catch (error) {
    if (error instanceof NativeTransferExecutionAuthorityError) throw error;
    throw new NativeTransferExecutionAuthorityError("invalid-native-result");
  }
}

function canonicalNativeResult(
  candidate: unknown,
  request: NativeTransferSigningRequest,
): NativeTransferSigningAuthorization {
  let outcome: unknown;
  try {
    const descriptor =
      candidate && typeof candidate === "object"
        ? Object.getOwnPropertyDescriptor(candidate, "outcome")
        : undefined;
    if (!descriptor?.enumerable || !("value" in descriptor)) {
      throw new NativeTransferExecutionAuthorityError("invalid-native-result");
    }
    outcome = descriptor.value;
  } catch (error) {
    if (error instanceof NativeTransferExecutionAuthorityError) throw error;
    throw new NativeTransferExecutionAuthorityError("invalid-native-result");
  }

  const result = exactDataRecord(
    candidate,
    outcome === "signed" ? SIGNED_RESULT_KEYS : TERMINAL_RESULT_KEYS,
  );
  if (result.outcome !== outcome || result.identity !== request.operationId) {
    throw new NativeTransferExecutionAuthorityError("invalid-native-result");
  }
  if (outcome !== "signed") {
    if (
      outcome !== "rejected" &&
      outcome !== "expired" &&
      outcome !== "interrupted"
    ) {
      throw new NativeTransferExecutionAuthorityError("invalid-native-result");
    }
    return Object.freeze({
      outcome,
      identity: request.operationId,
    });
  }

  if (
    result.phase !== "signed-transaction-evidence" ||
    result.broadcastable !== false ||
    result.operationId !== request.operationId ||
    result.preflightFingerprint !== request.preflightFingerprint ||
    result.evidenceExpiresAtMs !== request.evidenceExpiresAtMs ||
    typeof result.rawTransaction !== "string" ||
    typeof result.transactionHash !== "string"
  ) {
    throw new NativeTransferExecutionAuthorityError("invalid-native-result");
  }
  return Object.freeze({
    outcome: "signed",
    phase: "signed-transaction-evidence",
    broadcastable: false,
    operationId: request.operationId,
    identity: request.operationId,
    rawTransaction: result.rawTransaction,
    transactionHash: result.transactionHash,
    preflightFingerprint: request.preflightFingerprint,
    evidenceExpiresAtMs: request.evidenceExpiresAtMs,
  });
}

async function interruptAndRethrow(
  database: SQLiteDatabase,
  operationId: string,
  expectedUpdatedAt: number,
  updatedAt: number,
  error: unknown,
): Promise<never> {
  try {
    await interruptTransactionReview(database, {
      operationId,
      expectedUpdatedAt,
      updatedAt,
    });
  } catch (interruptionError) {
    throw new AggregateError(
      [error, interruptionError],
      "Native transfer failed and its live review could not be interrupted",
    );
  }
  throw error;
}

function sameFeeEditSource(
  preparation: Eip1559FeeEditPreparation,
  source: Awaited<ReturnType<typeof readTransactionOperation>>,
): source is NonNullable<Awaited<ReturnType<typeof readTransactionOperation>>> {
  return (
    source !== null &&
    source.state === "reviewing" &&
    source.operationId === preparation.source.operationId &&
    source.profile === preparation.source.profile &&
    source.chainId === preparation.source.chainId &&
    source.configFingerprint === preparation.source.configFingerprint &&
    source.preflightFingerprint === preparation.source.preflightFingerprint &&
    source.signerId === preparation.source.signerId &&
    source.signerAddress === preparation.source.signerAddress &&
    source.unsignedTransaction === preparation.source.unsignedTransaction &&
    source.createdAt === preparation.source.createdAt &&
    source.updatedAt === preparation.source.updatedAt
  );
}

async function currentFeeEditSource(
  database: SQLiteDatabase,
  candidate: unknown,
  nowMs: () => number,
): Promise<
  Readonly<{
    preparation: Eip1559FeeEditPreparation;
    source: NonNullable<Awaited<ReturnType<typeof readTransactionOperation>>>;
  }>
> {
  let preparation: Eip1559FeeEditPreparation;
  try {
    preparation = revalidateEip1559FeeEditPreparation(candidate);
    if (
      preparation.source.profile !== "native-transfer-type2-v1" ||
      readTime(nowMs) >= preparation.expiresAtMs
    ) {
      throw new Error("invalid fee edit");
    }
  } catch {
    throw new NativeTransferExecutionAuthorityError("fee-edit-invalid");
  }
  const source = await readTransactionOperation(
    database,
    preparation.source.operationId,
  );
  if (!sameFeeEditSource(preparation, source)) {
    throw new NativeTransferExecutionAuthorityError("fee-edit-invalid");
  }
  return Object.freeze({ preparation, source });
}

/**
 * Rebuild, review, and persist one local native transfer without granting any
 * broadcast authority. No retained screen preflight is accepted by this API.
 */
export async function executeNativeTransfer(
  database: SQLiteDatabase,
  rpc: RpcPort,
  signingFlow: NativeTransferSigningFlowPort,
  input: NativeTransferPreflightRequest,
  options: NativeTransferExecutionOptions,
): Promise<NativeTransferSigningAuthorization> {
  const nowMs = options.nowMs ?? Date.now;
  const lifecycle = executionLifecycle(options);
  const unbindRpc = bindRpcCancellation(rpc, lifecycle.signal);
  try {
    assertExecutionActive(lifecycle.signal);
    const preflight = await buildNativeTransferPreflight(
      database,
      rpc,
      input,
      nowMs,
    );
    assertExecutionActive(lifecycle.signal);
    const operationId = await createOperationId(options.randomBytes);
    if (
      activeOperationIds.has(operationId) ||
      (await readTransactionOperation(database, operationId))
    ) {
      throw new NativeTransferExecutionAuthorityError("operation-collision");
    }
    activeOperationIds.add(operationId);
    try {
      return await executeClaimedNativeTransfer(
        database,
        signingFlow,
        preflight,
        operationId,
        nowMs,
        options.beforeNativeSigning,
        undefined,
        undefined,
        lifecycle.signal,
        lifecycle.enterReview,
      );
    } finally {
      activeOperationIds.delete(operationId);
    }
  } finally {
    unbindRpc();
    lifecycle.dispose();
  }
}

/**
 * Admitted-only fee-edit seam. It shares the ordinary bounded AbortSignal and
 * deadline and additionally requires the native verifier to accept the exact
 * optional `reviewEvidence.feeEdit` proof.
 */
export async function executeAdmittedNativeTransferFeeEdit(
  database: SQLiteDatabase,
  rpc: RpcPort,
  signingFlow: NativeTransferSigningFlowPort,
  input: NativeTransferPreflightRequest,
  feeEditCandidate: unknown,
  options: NativeTransferExecutionOptions,
): Promise<NativeTransferSigningAuthorization> {
  const nowMs = options.nowMs ?? Date.now;
  const lifecycle = executionLifecycle(options);
  const unbindRpc = bindRpcCancellation(rpc, lifecycle.signal);
  let operationId: `txop:${string}` | null = null;
  try {
    assertExecutionActive(lifecycle.signal);
    const source = await currentFeeEditSource(
      database,
      feeEditCandidate,
      nowMs,
    );
    const preflight = await buildNativeTransferFeeEditPreflight(
      database,
      rpc,
      input,
      source.preparation,
      nowMs,
    );
    assertExecutionActive(lifecycle.signal);
    if (
      preflight.evidence.feeEdit?.fingerprint !==
        source.preparation.fingerprint ||
      readTime(nowMs) >= source.preparation.expiresAtMs
    )
      throw new NativeTransferExecutionAuthorityError("fee-edit-invalid");
    operationId = await createOperationId(options.randomBytes);
    if (activeOperationIds.has(operationId)) {
      throw new NativeTransferExecutionAuthorityError("operation-collision");
    }
    activeOperationIds.add(operationId);
    if (await readTransactionOperation(database, operationId)) {
      throw new NativeTransferExecutionAuthorityError("operation-collision");
    }
    const createdAt = readTime(nowMs);
    const request = createNativeTransferSigningRequest(
      preflight,
      operationId,
      createdAt,
    );
    let admittedReview: TransactionOperation;
    try {
      const consumed = await consumeTransactionReviewForFeeEdit(database, {
        source: source.source,
        sourceUpdatedAt: Math.max(readTime(nowMs), source.source.updatedAt + 1),
        successor: {
          operationId,
          profile: "native-transfer-type2-v1",
          chainId: request.chain.id,
          configFingerprint: request.configFingerprint,
          preflightFingerprint: request.preflightFingerprint,
          signerId: request.signer.id,
          signerAddress: request.signer.address,
          unsignedTransaction: request.transaction.unsignedSerialized,
          createdAt,
          updatedAt: createdAt,
        },
      });
      admittedReview = consumed.successor;
    } catch {
      throw new NativeTransferExecutionAuthorityError("fee-edit-invalid");
    }
    return await executeClaimedNativeTransfer(
      database,
      signingFlow,
      preflight,
      operationId,
      nowMs,
      options.beforeNativeSigning,
      createdAt,
      admittedReview,
      lifecycle.signal,
      lifecycle.enterReview,
    );
  } finally {
    if (operationId !== null) activeOperationIds.delete(operationId);
    unbindRpc();
    lifecycle.dispose();
  }
}

async function executeClaimedNativeTransfer(
  database: SQLiteDatabase,
  signingFlow: NativeTransferSigningFlowPort,
  preflight: Awaited<ReturnType<typeof buildNativeTransferPreflight>>,
  operationId: `txop:${string}`,
  nowMs: () => number,
  beforeNativeSigning: ((nonce: string) => Promise<void>) | undefined,
  createdAt = readTime(nowMs),
  admittedReview?: TransactionOperation,
  signal?: AbortSignal,
  enterReview?: (expiresAtMs: number) => void,
): Promise<NativeTransferSigningAuthorization> {
  const signingRequest = createNativeTransferSigningRequest(
    preflight,
    operationId,
    createdAt,
  );
  const reviewing = admittedReview
    ? admittedReview
    : await beginTransactionReview(database, {
        operationId,
        profile: "native-transfer-type2-v1",
        chainId: signingRequest.chain.id,
        configFingerprint: signingRequest.configFingerprint,
        preflightFingerprint: signingRequest.preflightFingerprint,
        signerId: signingRequest.signer.id,
        signerAddress: signingRequest.signer.address,
        unsignedTransaction: signingRequest.transaction.unsignedSerialized,
        createdAt,
        updatedAt: createdAt,
      });
  if (
    reviewing.state !== "reviewing" ||
    reviewing.operationId !== operationId ||
    reviewing.profile !== "native-transfer-type2-v1" ||
    reviewing.chainId !== signingRequest.chain.id ||
    reviewing.configFingerprint !== signingRequest.configFingerprint ||
    reviewing.preflightFingerprint !== signingRequest.preflightFingerprint ||
    reviewing.signerId !== signingRequest.signer.id ||
    reviewing.signerAddress !== signingRequest.signer.address ||
    reviewing.unsignedTransaction !==
      signingRequest.transaction.unsignedSerialized ||
    reviewing.createdAt !== createdAt ||
    reviewing.updatedAt !== createdAt
  ) {
    throw new NativeTransferExecutionAuthorityError("operation-collision");
  }

  let untrustedResult: unknown;
  const cancelNative = () => {
    try {
      void signingFlow
        .cancelNativeTransfer?.(operationId)
        .catch(() => undefined);
    } catch {
      // The caller-owned abort fence remains authoritative.
    }
  };
  signal?.addEventListener("abort", cancelNative, { once: true });
  try {
    if (signal) assertExecutionActive(signal);
    const addressSafety = signingFlow.showsAddressSafety
      ? await assessOutboundAddresses(
          database,
          signingRequest.signer.id,
          [signingRequest.recipient.address],
          createdAt,
        )
      : undefined;
    if (signal) assertExecutionActive(signal);
    await beforeNativeSigning?.(signingRequest.transaction.nonce);
    if (signal) assertExecutionActive(signal);
    enterReview?.(signingRequest.evidenceExpiresAtMs);
    const recipientCode = preflight.evidence.code.recipient;
    const nativeWork = signingFlow.nativeTransfer(
      signingRequest,
      recipientCode.classification === "contract"
        ? recipientCode.hash
        : undefined,
      addressSafety,
    );
    untrustedResult = signal
      ? await awaitNativeResult(nativeWork, signal)
      : await nativeWork;
    if (signal) assertExecutionActive(signal);
  } catch (error) {
    const { updatedAt } = terminalTime(nowMs, reviewing.updatedAt);
    return interruptAndRethrow(
      database,
      operationId,
      reviewing.updatedAt,
      updatedAt,
      error,
    );
  } finally {
    signal?.removeEventListener("abort", cancelNative);
  }

  const { observedAt, updatedAt } = terminalTime(nowMs, reviewing.updatedAt);
  if (observedAt === null) {
    return interruptAndRethrow(
      database,
      operationId,
      reviewing.updatedAt,
      updatedAt,
      new NativeTransferExecutionAuthorityError("invalid-clock"),
    );
  }
  let result: NativeTransferSigningAuthorization;
  try {
    result = canonicalNativeResult(untrustedResult, signingRequest);
  } catch (error) {
    return interruptAndRethrow(
      database,
      operationId,
      reviewing.updatedAt,
      updatedAt,
      error,
    );
  }

  if (result.outcome !== "signed") {
    await interruptTransactionReview(database, {
      operationId,
      expectedUpdatedAt: reviewing.updatedAt,
      updatedAt,
    });
    return result;
  }
  if (observedAt >= signingRequest.evidenceExpiresAtMs) {
    return interruptAndRethrow(
      database,
      operationId,
      reviewing.updatedAt,
      updatedAt,
      new NativeTransferExecutionAuthorityError("invalid-native-result"),
    );
  }

  // Persistence failure intentionally leaves `reviewing`: startup recovery
  // interrupts it, and this function never retries or releases signed bytes.
  await recordSignedTransaction(database, {
    operationId,
    expectedUpdatedAt: reviewing.updatedAt,
    rawTransaction: result.rawTransaction,
    hash: result.transactionHash,
    updatedAt,
  });
  return result;
}
