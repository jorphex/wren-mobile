import type { SQLiteDatabase } from "expo-sqlite";

import {
  beginTransactionReview,
  interruptTransactionReview,
  readTransactionOperation,
  recordSignedTransaction,
} from "../adapters/sqlite/transactionOperations";
import {
  createNativeTransferSigningRequest,
  type NativeTransferSigningAuthorization,
  type NativeTransferSigningRequest,
} from "../domain/nativeTransferExecution";
import type { RpcPort } from "../ports/rpc";
import type { NativeTransferSigningFlowPort } from "../ports/vault";
import {
  buildNativeTransferPreflight,
  type NativeTransferPreflightRequest,
} from "./nativeTransferPreflight";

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

export type NativeTransferExecutionAuthorityErrorCode =
  | "secure-random-unavailable"
  | "invalid-clock"
  | "invalid-native-result"
  | "operation-collision";

export class NativeTransferExecutionAuthorityError extends Error {
  constructor(readonly code: NativeTransferExecutionAuthorityErrorCode) {
    super(`Native transfer execution failed: ${code}`);
    this.name = "NativeTransferExecutionAuthorityError";
  }
}

export interface NativeTransferExecutionOptions {
  /** Must return bytes from a platform cryptographically secure generator. */
  readonly randomBytes: (length: number) => Promise<Uint8Array>;
  readonly nowMs?: () => number;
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
  const preflight = await buildNativeTransferPreflight(
    database,
    rpc,
    input,
    nowMs,
  );
  const operationId = await createOperationId(options.randomBytes);
  if (activeOperationIds.has(operationId)) {
    throw new NativeTransferExecutionAuthorityError("operation-collision");
  }
  activeOperationIds.add(operationId);
  try {
    if (await readTransactionOperation(database, operationId)) {
      throw new NativeTransferExecutionAuthorityError("operation-collision");
    }
    return await executeClaimedNativeTransfer(
      database,
      signingFlow,
      preflight,
      operationId,
      nowMs,
    );
  } finally {
    activeOperationIds.delete(operationId);
  }
}

async function executeClaimedNativeTransfer(
  database: SQLiteDatabase,
  signingFlow: NativeTransferSigningFlowPort,
  preflight: Awaited<ReturnType<typeof buildNativeTransferPreflight>>,
  operationId: `txop:${string}`,
  nowMs: () => number,
): Promise<NativeTransferSigningAuthorization> {
  const createdAt = readTime(nowMs);
  const signingRequest = createNativeTransferSigningRequest(
    preflight,
    operationId,
    createdAt,
  );
  const reviewing = await beginTransactionReview(database, {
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

  let untrustedResult: unknown;
  try {
    untrustedResult = await signingFlow.nativeTransfer(signingRequest);
  } catch (error) {
    const { updatedAt } = terminalTime(nowMs, reviewing.updatedAt);
    return interruptAndRethrow(
      database,
      operationId,
      reviewing.updatedAt,
      updatedAt,
      error,
    );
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
