import type { SQLiteDatabase } from "expo-sqlite";
import { assessOutboundAddresses } from "./addressSafety";
import { outboundAddressTargets } from "../domain/addressSafety";

import {
  beginTransactionReview,
  consumeTransactionReviewForFeeEdit,
  CONTRACT_CALL_TRANSACTION_PROFILE,
  interruptTransactionReview,
  readTransactionOperation,
  recordSignedTransaction,
  type TransactionOperation,
} from "../adapters/sqlite/transactionOperations";
import {
  createContractCallSigningRequest,
  verifyContractCallSigningResult,
  type ContractCallSigningAuthorization,
  type ContractCallSigningRequest,
} from "../domain/contractCallExecution";
import {
  revalidateEip1559FeeEditPreparation,
  type Eip1559FeeEditPreparation,
} from "../domain/eip1559FeeEdit";
import type { RpcPort } from "../ports/rpc";
import type { ContractCallSigningFlowPort } from "../ports/vault";
import {
  buildContractCallFeeEditPreflight,
  buildContractCallPreflight,
  type LoadContractCallBalanceChanges,
} from "./contractCallPreflight";

const OPERATION_RANDOM_BYTES = 16;
const SIGNED_RESULT_KEYS = Object.freeze([
  "outcome",
  "phase",
  "profile",
  "broadcastable",
  "operationId",
  "identity",
  "rawTransaction",
  "transactionHash",
  "preflightFingerprint",
  "intentFingerprint",
  "evidenceExpiresAtMs",
]);
const TERMINAL_RESULT_KEYS = Object.freeze(["outcome", "identity"]);
const activeOperationIds = new Set<string>();
const EXECUTION_TIMEOUT_MS = 30_000;

export type ContractCallExecutionAuthorityErrorCode =
  | "secure-random-unavailable"
  | "invalid-clock"
  | "invalid-native-result"
  | "operation-collision"
  | "invalid-options"
  | "fee-edit-invalid"
  | "unavailable";

export class ContractCallExecutionAuthorityError extends Error {
  constructor(readonly code: ContractCallExecutionAuthorityErrorCode) {
    super(`Contract call execution failed: ${code}`);
    this.name = "ContractCallExecutionAuthorityError";
  }
}

export interface ContractCallExecutionOptions {
  /** Must return bytes from a platform cryptographically secure generator. */
  readonly randomBytes: (length: number) => Promise<Uint8Array>;
  readonly nowMs?: () => number;
  readonly requestedGasLimit?: bigint;
  /** A transport-owned live-authority fence immediately before native signing. */
  readonly beforeNativeSigning?: (nonce: string) => Promise<void>;
  readonly signal?: AbortSignal;
  /** Bounds preparation; native review remains bounded by its exact evidence expiry. */
  readonly timeoutMs?: number;
}

interface CanonicalOptions {
  readonly randomBytes: (length: number) => Promise<Uint8Array>;
  readonly nowMs: () => number;
  readonly requestedGasLimit?: bigint;
  readonly beforeNativeSigning?: (nonce: string) => Promise<void>;
  readonly signal?: AbortSignal;
  readonly timeoutMs: number;
}

function captureOptions(candidate: unknown): CanonicalOptions {
  try {
    if (
      !candidate ||
      typeof candidate !== "object" ||
      Array.isArray(candidate)
    ) {
      throw new Error("invalid options");
    }
    const prototype = Object.getPrototypeOf(candidate);
    const keys = Reflect.ownKeys(candidate);
    if (
      (prototype !== Object.prototype && prototype !== null) ||
      keys.length < 1 ||
      keys.length > 6 ||
      keys.some(
        (key) =>
          typeof key !== "string" ||
          (key !== "randomBytes" &&
            key !== "nowMs" &&
            key !== "requestedGasLimit" &&
            key !== "beforeNativeSigning" &&
            key !== "signal" &&
            key !== "timeoutMs"),
      )
    ) {
      throw new Error("invalid options");
    }
    const randomDescriptor = Object.getOwnPropertyDescriptor(
      candidate,
      "randomBytes",
    );
    const nowDescriptor = Object.getOwnPropertyDescriptor(candidate, "nowMs");
    const gasLimitDescriptor = Object.getOwnPropertyDescriptor(
      candidate,
      "requestedGasLimit",
    );
    const beforeNativeSigningDescriptor = Object.getOwnPropertyDescriptor(
      candidate,
      "beforeNativeSigning",
    );
    const signalDescriptor = Object.getOwnPropertyDescriptor(
      candidate,
      "signal",
    );
    const timeoutDescriptor = Object.getOwnPropertyDescriptor(
      candidate,
      "timeoutMs",
    );
    if (
      !randomDescriptor?.enumerable ||
      !("value" in randomDescriptor) ||
      typeof randomDescriptor.value !== "function" ||
      (nowDescriptor !== undefined &&
        (!nowDescriptor.enumerable ||
          !("value" in nowDescriptor) ||
          typeof nowDescriptor.value !== "function")) ||
      (gasLimitDescriptor !== undefined &&
        (!gasLimitDescriptor.enumerable ||
          !("value" in gasLimitDescriptor) ||
          typeof gasLimitDescriptor.value !== "bigint")) ||
      (beforeNativeSigningDescriptor !== undefined &&
        (!beforeNativeSigningDescriptor.enumerable ||
          !("value" in beforeNativeSigningDescriptor) ||
          typeof beforeNativeSigningDescriptor.value !== "function")) ||
      (signalDescriptor !== undefined &&
        (!signalDescriptor.enumerable ||
          !("value" in signalDescriptor) ||
          !(signalDescriptor.value instanceof AbortSignal))) ||
      (timeoutDescriptor !== undefined &&
        (!timeoutDescriptor.enumerable ||
          !("value" in timeoutDescriptor) ||
          !Number.isSafeInteger(timeoutDescriptor.value) ||
          (timeoutDescriptor.value as number) <= 0 ||
          (timeoutDescriptor.value as number) > EXECUTION_TIMEOUT_MS))
    ) {
      throw new Error("invalid options");
    }
    return Object.freeze({
      randomBytes: randomDescriptor.value as CanonicalOptions["randomBytes"],
      nowMs: (nowDescriptor?.value ?? Date.now) as () => number,
      ...(gasLimitDescriptor !== undefined && {
        requestedGasLimit: gasLimitDescriptor.value as bigint,
      }),
      ...(beforeNativeSigningDescriptor !== undefined && {
        beforeNativeSigning: beforeNativeSigningDescriptor.value as (
          nonce: string,
        ) => Promise<void>,
      }),
      ...(signalDescriptor !== undefined && {
        signal: signalDescriptor.value as AbortSignal,
      }),
      timeoutMs:
        timeoutDescriptor !== undefined
          ? (timeoutDescriptor.value as number)
          : EXECUTION_TIMEOUT_MS,
    });
  } catch {
    throw new ContractCallExecutionAuthorityError("invalid-options");
  }
}

function assertExecutionActive(signal: AbortSignal): void {
  if (signal.aborted)
    throw new ContractCallExecutionAuthorityError("unavailable");
}

function executionLifecycle(options: CanonicalOptions): Readonly<{
  signal: AbortSignal;
  beginReview: (expiresAtMs: number, nowMs: number) => void;
  dispose: () => void;
}> {
  const deadline = new AbortController();
  const relay = () => deadline.abort();
  options.signal?.addEventListener("abort", relay, { once: true });
  if (options.signal?.aborted) deadline.abort();
  let timer = setTimeout(() => deadline.abort(), options.timeoutMs);
  return Object.freeze({
    signal: deadline.signal,
    beginReview: (expiresAtMs: number, nowMs: number) => {
      assertExecutionActive(deadline.signal);
      clearTimeout(timer);
      // The native request already binds this expiry. Preparation latency must
      // not spend a separate, shorter timer while the user reads that review.
      timer = setTimeout(
        () => deadline.abort(),
        Math.max(0, Math.min(60_000, expiresAtMs - nowMs)),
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
    rejectAbort?.(new ContractCallExecutionAuthorityError("unavailable"));
  signal.addEventListener("abort", cancel, { once: true });
  void work.catch(() => undefined);
  try {
    return await Promise.race([work, aborted]);
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}

function terminalTime(
  nowMs: () => number,
  previous: number,
): Readonly<{ observedAt: number | null; updatedAt: number }> {
  const minimum = previous + 1;
  if (
    !Number.isSafeInteger(previous) ||
    previous <= 0 ||
    !Number.isSafeInteger(minimum)
  ) {
    throw new ContractCallExecutionAuthorityError("invalid-clock");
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
  randomBytes: CanonicalOptions["randomBytes"],
): Promise<`txop:${string}`> {
  let owned: Uint8Array;
  try {
    const candidate = await randomBytes(OPERATION_RANDOM_BYTES);
    if (
      !(candidate instanceof Uint8Array) ||
      Object.getPrototypeOf(candidate) !== Uint8Array.prototype
    ) {
      throw new Error("invalid random bytes");
    }
    owned = Uint8Array.prototype.slice.call(candidate) as Uint8Array;
  } catch {
    throw new ContractCallExecutionAuthorityError("secure-random-unavailable");
  }
  if (owned.length !== OPERATION_RANDOM_BYTES) {
    throw new ContractCallExecutionAuthorityError("secure-random-unavailable");
  }
  let hex = "";
  for (const byte of owned) hex += byte.toString(16).padStart(2, "0");
  return `txop:${hex}`;
}

function canonicalNativeResult(
  request: ContractCallSigningRequest,
  candidate: unknown,
  observedAt: number,
): ContractCallSigningAuthorization {
  let outcome: unknown;
  try {
    const descriptor =
      candidate && typeof candidate === "object"
        ? Object.getOwnPropertyDescriptor(candidate, "outcome")
        : undefined;
    if (!descriptor?.enumerable || !("value" in descriptor)) {
      throw new Error("invalid native result");
    }
    outcome = descriptor.value;
  } catch {
    throw new ContractCallExecutionAuthorityError("invalid-native-result");
  }
  let record: Record<string, unknown>;
  try {
    if (
      !candidate ||
      typeof candidate !== "object" ||
      Array.isArray(candidate)
    ) {
      throw new Error("invalid native result");
    }
    const prototype = Object.getPrototypeOf(candidate);
    const keys = Reflect.ownKeys(candidate);
    const expected =
      outcome === "signed" ? SIGNED_RESULT_KEYS : TERMINAL_RESULT_KEYS;
    if (
      (prototype !== Object.prototype && prototype !== null) ||
      keys.length !== expected.length ||
      keys.some((key) => typeof key !== "string" || !expected.includes(key))
    ) {
      throw new Error("invalid native result");
    }
    record = Object.create(null) as Record<string, unknown>;
    for (const key of expected) {
      const descriptor = Object.getOwnPropertyDescriptor(candidate, key);
      if (!descriptor?.enumerable || !("value" in descriptor)) {
        throw new Error("invalid native result");
      }
      record[key] = descriptor.value;
    }
  } catch {
    throw new ContractCallExecutionAuthorityError("invalid-native-result");
  }
  if (record.outcome !== outcome || record.identity !== request.operationId) {
    throw new ContractCallExecutionAuthorityError("invalid-native-result");
  }
  if (outcome !== "signed") {
    try {
      return verifyContractCallSigningResult(request, record, () => observedAt);
    } catch {
      throw new ContractCallExecutionAuthorityError("invalid-native-result");
    }
  }
  if (
    record.phase !== "signed-contract-call-evidence" ||
    record.profile !== CONTRACT_CALL_TRANSACTION_PROFILE ||
    record.broadcastable !== false ||
    record.operationId !== request.operationId ||
    record.preflightFingerprint !== request.preflightFingerprint ||
    record.intentFingerprint !== request.intent.fingerprint ||
    record.evidenceExpiresAtMs !== request.evidenceExpiresAtMs ||
    typeof record.rawTransaction !== "string" ||
    typeof record.transactionHash !== "string"
  ) {
    throw new ContractCallExecutionAuthorityError("invalid-native-result");
  }
  let verified: ContractCallSigningAuthorization;
  try {
    verified = verifyContractCallSigningResult(
      request,
      {
        outcome: "signed",
        identity: request.operationId,
        rawTransaction: record.rawTransaction,
      },
      () => observedAt,
    );
  } catch {
    throw new ContractCallExecutionAuthorityError("invalid-native-result");
  }
  if (
    verified.outcome !== "signed" ||
    verified.transactionHash !== record.transactionHash
  ) {
    throw new ContractCallExecutionAuthorityError("invalid-native-result");
  }
  return verified;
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
      "Contract call failed and its live review could not be interrupted",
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
    if (nowMs() >= preparation.expiresAtMs) throw new Error("expired");
  } catch {
    throw new ContractCallExecutionAuthorityError("fee-edit-invalid");
  }
  const source = await readTransactionOperation(
    database,
    preparation.source.operationId,
  );
  if (
    preparation.source.profile !== CONTRACT_CALL_TRANSACTION_PROFILE ||
    !sameFeeEditSource(preparation, source)
  ) {
    throw new ContractCallExecutionAuthorityError("fee-edit-invalid");
  }
  return Object.freeze({ preparation, source });
}

/**
 * Rebuilds, reviews, and durably records one single contract call without
 * granting submission authority. The native and WalletConnect gates remain
 * independently disabled; retained screen preflight evidence is never input.
 */
export async function executeContractCall(
  database: SQLiteDatabase,
  rpc: RpcPort,
  signingFlow: ContractCallSigningFlowPort,
  authorityCandidate: unknown,
  paramsCandidate: unknown,
  optionsCandidate: ContractCallExecutionOptions,
): Promise<ContractCallSigningAuthorization> {
  const options = captureOptions(optionsCandidate);
  const lifecycle = executionLifecycle(options);
  const unbindRpc = bindRpcCancellation(rpc, lifecycle.signal);
  let operationId: `txop:${string}` | null = null;
  try {
    assertExecutionActive(lifecycle.signal);
    let loadBalanceChanges: LoadContractCallBalanceChanges | undefined;
    const preflight = await buildContractCallPreflight(
      database,
      rpc,
      authorityCandidate,
      paramsCandidate,
      {
        nowMs: options.nowMs,
        ...(signingFlow.showsBalancePreview && {
          onBalancePreview: (load) => {
            loadBalanceChanges = load;
          },
        }),
        ...(options.requestedGasLimit !== undefined && {
          requestedGasLimit: options.requestedGasLimit,
        }),
      },
    );
    assertExecutionActive(lifecycle.signal);
    operationId = await createOperationId(options.randomBytes);
    if (
      activeOperationIds.has(operationId) ||
      (await readTransactionOperation(database, operationId))
    ) {
      throw new ContractCallExecutionAuthorityError("operation-collision");
    }
    activeOperationIds.add(operationId);
    lifecycle.beginReview(preflight.evidence.expiresAtMs, options.nowMs());
    return await executeClaimedContractCall(
      database,
      signingFlow,
      preflight,
      operationId,
      options.nowMs,
      options.beforeNativeSigning,
      undefined,
      lifecycle.signal,
      loadBalanceChanges,
    );
  } finally {
    if (operationId !== null) activeOperationIds.delete(operationId);
    unbindRpc();
    lifecycle.dispose();
  }
}

/**
 * Admitted-only fee-edit seam. It atomically retires one reviewing source and
 * records a distinct review that must pass the same bounded AbortSignal/deadline,
 * fresh configured-RPC authority, nonce, code, simulation, and funding checks.
 */
export async function executeAdmittedContractCallFeeEdit(
  database: SQLiteDatabase,
  rpc: RpcPort,
  signingFlow: ContractCallSigningFlowPort,
  authorityCandidate: unknown,
  paramsCandidate: unknown,
  feeEditCandidate: unknown,
  optionsCandidate: ContractCallExecutionOptions,
): Promise<ContractCallSigningAuthorization> {
  const options = captureOptions(optionsCandidate);
  const lifecycle = executionLifecycle(options);
  const unbindRpc = bindRpcCancellation(rpc, lifecycle.signal);
  let operationId: `txop:${string}` | null = null;
  try {
    assertExecutionActive(lifecycle.signal);
    const source = await currentFeeEditSource(
      database,
      feeEditCandidate,
      options.nowMs,
    );
    let loadBalanceChanges: LoadContractCallBalanceChanges | undefined;
    const preflight = await buildContractCallFeeEditPreflight(
      database,
      rpc,
      authorityCandidate,
      paramsCandidate,
      source.preparation,
      {
        nowMs: options.nowMs,
        ...(signingFlow.showsBalancePreview && {
          onBalancePreview: (load) => {
            loadBalanceChanges = load;
          },
        }),
        ...(options.requestedGasLimit !== undefined && {
          requestedGasLimit: options.requestedGasLimit,
        }),
      },
    );
    assertExecutionActive(lifecycle.signal);
    if (
      preflight.evidence.feeEdit?.fingerprint !==
        source.preparation.fingerprint ||
      options.nowMs() >= source.preparation.expiresAtMs
    )
      throw new ContractCallExecutionAuthorityError("fee-edit-invalid");
    operationId = await createOperationId(options.randomBytes);
    if (
      activeOperationIds.has(operationId) ||
      (await readTransactionOperation(database, operationId))
    ) {
      throw new ContractCallExecutionAuthorityError("operation-collision");
    }
    activeOperationIds.add(operationId);
    const createdAt = preflight.evidence.evaluatedAtMs;
    const request = createContractCallSigningRequest(
      preflight,
      operationId,
      createdAt,
    );
    let admittedReview: TransactionOperation;
    try {
      const consumed = await consumeTransactionReviewForFeeEdit(database, {
        source: source.source,
        sourceUpdatedAt: Math.max(options.nowMs(), source.source.updatedAt + 1),
        successor: {
          operationId,
          profile: CONTRACT_CALL_TRANSACTION_PROFILE,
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
      throw new ContractCallExecutionAuthorityError("fee-edit-invalid");
    }
    lifecycle.beginReview(preflight.evidence.expiresAtMs, options.nowMs());
    return await executeClaimedContractCall(
      database,
      signingFlow,
      preflight,
      operationId,
      options.nowMs,
      options.beforeNativeSigning,
      admittedReview,
      lifecycle.signal,
      loadBalanceChanges,
    );
  } finally {
    if (operationId !== null) activeOperationIds.delete(operationId);
    unbindRpc();
    lifecycle.dispose();
  }
}

async function executeClaimedContractCall(
  database: SQLiteDatabase,
  signingFlow: ContractCallSigningFlowPort,
  preflight: Awaited<ReturnType<typeof buildContractCallPreflight>>,
  operationId: `txop:${string}`,
  nowMs: () => number,
  beforeNativeSigning: ((nonce: string) => Promise<void>) | undefined,
  admittedReview?: TransactionOperation,
  signal?: AbortSignal,
  loadBalanceChanges?: LoadContractCallBalanceChanges,
): Promise<ContractCallSigningAuthorization> {
  const createdAt = preflight.evidence.evaluatedAtMs;
  if (!Number.isSafeInteger(createdAt) || createdAt <= 0) {
    throw new ContractCallExecutionAuthorityError("invalid-clock");
  }
  const request = createContractCallSigningRequest(
    preflight,
    operationId,
    createdAt,
  );
  const reviewing = admittedReview
    ? admittedReview
    : await beginTransactionReview(database, {
        operationId,
        profile: CONTRACT_CALL_TRANSACTION_PROFILE,
        chainId: request.chain.id,
        configFingerprint: request.configFingerprint,
        preflightFingerprint: request.preflightFingerprint,
        signerId: request.signer.id,
        signerAddress: request.signer.address,
        unsignedTransaction: request.transaction.unsignedSerialized,
        createdAt,
        updatedAt: createdAt,
      });
  if (
    reviewing.state !== "reviewing" ||
    reviewing.operationId !== operationId ||
    reviewing.profile !== CONTRACT_CALL_TRANSACTION_PROFILE ||
    reviewing.chainId !== request.chain.id ||
    reviewing.configFingerprint !== request.configFingerprint ||
    reviewing.preflightFingerprint !== request.preflightFingerprint ||
    reviewing.signerId !== request.signer.id ||
    reviewing.signerAddress !== request.signer.address ||
    reviewing.unsignedTransaction !== request.transaction.unsignedSerialized ||
    reviewing.createdAt !== createdAt ||
    reviewing.updatedAt !== createdAt
  ) {
    throw new ContractCallExecutionAuthorityError("operation-collision");
  }

  let untrustedResult: unknown;
  const cancelNative = () => {
    try {
      void signingFlow.cancelContractCall?.(operationId).catch(() => undefined);
    } catch {
      // The caller-owned abort fence remains authoritative.
    }
  };
  signal?.addEventListener("abort", cancelNative, { once: true });
  try {
    if (signal) assertExecutionActive(signal);
    const balanceChanges = await loadBalanceChanges?.();
    const { to, data, value } = request.transaction;
    const addressSafety = signingFlow.showsAddressSafety
      ? await assessOutboundAddresses(
          database,
          request.signer.id,
          outboundAddressTargets(to, data, BigInt(value)),
          createdAt,
        )
      : undefined;
    if (signal) assertExecutionActive(signal);
    await beforeNativeSigning?.(request.transaction.nonce);
    if (signal) assertExecutionActive(signal);
    const nativeWork = signingFlow.contractCall(
      request,
      balanceChanges,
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
      new ContractCallExecutionAuthorityError("invalid-clock"),
    );
  }
  let result: ContractCallSigningAuthorization;
  try {
    result = canonicalNativeResult(request, untrustedResult, observedAt);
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

  // A terminal persistence failure intentionally leaves `reviewing`: startup
  // recovery interrupts it, and this function never returns or retries bytes.
  await recordSignedTransaction(database, {
    operationId,
    expectedUpdatedAt: reviewing.updatedAt,
    rawTransaction: result.rawTransaction,
    hash: result.transactionHash,
    updatedAt,
  });
  return result;
}
