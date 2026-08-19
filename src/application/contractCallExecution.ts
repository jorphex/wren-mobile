import type { SQLiteDatabase } from "expo-sqlite";

import {
  beginTransactionReview,
  CONTRACT_CALL_TRANSACTION_PROFILE,
  interruptTransactionReview,
  readTransactionOperation,
  recordSignedTransaction,
} from "../adapters/sqlite/transactionOperations";
import {
  createContractCallSigningRequest,
  verifyContractCallSigningResult,
  type ContractCallSigningAuthorization,
  type ContractCallSigningRequest,
} from "../domain/contractCallExecution";
import type { RpcPort } from "../ports/rpc";
import type { ContractCallSigningFlowPort } from "../ports/vault";
import { buildContractCallPreflight } from "./contractCallPreflight";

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

export type ContractCallExecutionAuthorityErrorCode =
  | "secure-random-unavailable"
  | "invalid-clock"
  | "invalid-native-result"
  | "operation-collision"
  | "invalid-options";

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
}

interface CanonicalOptions {
  readonly randomBytes: (length: number) => Promise<Uint8Array>;
  readonly nowMs: () => number;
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
      keys.length > 2 ||
      keys.some(
        (key) =>
          typeof key !== "string" || (key !== "randomBytes" && key !== "nowMs"),
      )
    ) {
      throw new Error("invalid options");
    }
    const randomDescriptor = Object.getOwnPropertyDescriptor(
      candidate,
      "randomBytes",
    );
    const nowDescriptor = Object.getOwnPropertyDescriptor(candidate, "nowMs");
    if (
      !randomDescriptor?.enumerable ||
      !("value" in randomDescriptor) ||
      typeof randomDescriptor.value !== "function" ||
      (nowDescriptor !== undefined &&
        (!nowDescriptor.enumerable ||
          !("value" in nowDescriptor) ||
          typeof nowDescriptor.value !== "function"))
    ) {
      throw new Error("invalid options");
    }
    return Object.freeze({
      randomBytes: randomDescriptor.value as CanonicalOptions["randomBytes"],
      nowMs: (nowDescriptor?.value ?? Date.now) as () => number,
    });
  } catch {
    throw new ContractCallExecutionAuthorityError("invalid-options");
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
  const preflight = await buildContractCallPreflight(
    database,
    rpc,
    authorityCandidate,
    paramsCandidate,
    { nowMs: options.nowMs },
  );
  const operationId = await createOperationId(options.randomBytes);
  if (activeOperationIds.has(operationId)) {
    throw new ContractCallExecutionAuthorityError("operation-collision");
  }
  activeOperationIds.add(operationId);
  try {
    if (await readTransactionOperation(database, operationId)) {
      throw new ContractCallExecutionAuthorityError("operation-collision");
    }
    return await executeClaimedContractCall(
      database,
      signingFlow,
      preflight,
      operationId,
      options.nowMs,
    );
  } finally {
    activeOperationIds.delete(operationId);
  }
}

async function executeClaimedContractCall(
  database: SQLiteDatabase,
  signingFlow: ContractCallSigningFlowPort,
  preflight: Awaited<ReturnType<typeof buildContractCallPreflight>>,
  operationId: `txop:${string}`,
  nowMs: () => number,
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
  const reviewing = await beginTransactionReview(database, {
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

  let untrustedResult: unknown;
  try {
    untrustedResult = await signingFlow.contractCall(request);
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
