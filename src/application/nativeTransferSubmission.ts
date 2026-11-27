import type { SQLiteDatabase } from "expo-sqlite";

import { computeRpcConfigFingerprint } from "../adapters/rpc/router";
import {
  readEvmChainRegistry,
  readEvmChainRegistryInTransaction,
} from "../adapters/sqlite/chains";
import {
  beginTransactionSubmissionInTransaction,
  markTransactionSubmissionUncertain,
  markTransactionSubmitted,
  readTransactionOperation,
  transactionRpcReference,
  type TransactionOperation,
} from "../adapters/sqlite/transactionOperations";
import type { EvmChainConfig } from "../domain/chain";
import type { ExactRawTransactionSubmissionPort } from "../ports/rawTransactionSubmission";
import type { RpcPort, RpcReadSession, RpcReferenceBlock } from "../ports/rpc";

const RECONCILIATION_METHODS = Object.freeze([
  "eth_getTransactionReceipt",
  "eth_getTransactionByHash",
]);

export interface NativeTransferSubmissionPorts {
  readonly createReadPort: (chain: EvmChainConfig) => RpcPort;
  readonly createSubmissionPort: (
    chain: EvmChainConfig,
    referenceBlock: RpcReferenceBlock,
  ) => ExactRawTransactionSubmissionPort;
}

export interface NativeTransferSubmissionOptions {
  readonly nowMs?: () => number;
  readonly signal?: AbortSignal;
}

export type NativeTransferSubmissionErrorCode =
  | "operation-unavailable"
  | "network-changed"
  | "invalid-clock"
  | "cancelled"
  | "submission-uncertain"
  | "reconciliation-uncertain";

export class NativeTransferSubmissionError extends Error {
  constructor(readonly code: NativeTransferSubmissionErrorCode) {
    super(`Native transfer submission failed: ${code}`);
    this.name = "NativeTransferSubmissionError";
  }
}

interface BoundPorts {
  readonly read: RpcPort;
  readonly submission: ExactRawTransactionSubmissionPort;
  readonly referenceBlock: RpcReferenceBlock;
}

interface CleanupPorts {
  readonly read?: RpcPort | undefined;
  readonly submission?: ExactRawTransactionSubmissionPort | undefined;
}

interface ReservedTimes {
  readonly beginAt: number;
  readonly finishAt: number;
}

function fail(code: NativeTransferSubmissionErrorCode): never {
  throw new NativeTransferSubmissionError(code);
}

function readClock(nowMs: () => number): number {
  let value: number;
  try {
    value = nowMs();
  } catch {
    fail("invalid-clock");
  }
  if (!Number.isSafeInteger(value) || value <= 0) fail("invalid-clock");
  return value;
}

function advanceTime(previous: number, observed: number): number {
  if (!Number.isSafeInteger(previous) || previous <= 0) fail("invalid-clock");
  const minimum = previous + 1;
  if (!Number.isSafeInteger(minimum)) fail("invalid-clock");
  const value = Math.max(minimum, observed);
  if (!Number.isSafeInteger(value)) fail("invalid-clock");
  return value;
}

/** Both transition timestamps are fixed before any network work begins. */
function reserveTimes(previous: number, nowMs: () => number): ReservedTimes {
  const beginAt = advanceTime(previous, readClock(nowMs));
  const finishAt = advanceTime(beginAt, readClock(nowMs));
  return Object.freeze({ beginAt, finishAt });
}

function fingerprint(chain: EvmChainConfig): string {
  return computeRpcConfigFingerprint({
    chainId: chain.id,
    endpoints: chain.rpcEndpoints,
  });
}

function safeCancel(port: Pick<RpcPort, "cancelPending"> | undefined): void {
  try {
    port?.cancelPending();
  } catch {
    // Cancellation is cleanup only; authority is decided by persisted state.
  }
}

function safeClose(session: RpcReadSession | undefined): void {
  try {
    session?.close();
  } catch {
    // Session closure is idempotent cleanup only.
  }
}

function cancelPorts(ports: CleanupPorts): void {
  safeCancel(ports.read);
  safeCancel(ports.submission);
}

function exactPortProvenance(
  port: Pick<RpcPort, "getChainId" | "getConfigFingerprint">,
  chain: EvmChainConfig,
  expectedFingerprint: string,
): boolean {
  try {
    return (
      port.getChainId() === chain.id &&
      port.getConfigFingerprint() === expectedFingerprint
    );
  } catch {
    return false;
  }
}

async function bindPorts(
  database: SQLiteDatabase,
  operation: TransactionOperation,
  factories: NativeTransferSubmissionPorts,
): Promise<BoundPorts> {
  let read: RpcPort | undefined;
  let submission: ExactRawTransactionSubmissionPort | undefined;
  try {
    const snapshot = await readEvmChainRegistry(database);
    const chain = snapshot.chains.find(
      (candidate) => candidate.id === operation.chainId,
    );
    if (!chain?.enabled || fingerprint(chain) !== operation.configFingerprint) {
      fail("network-changed");
    }
    const referenceBlock = transactionRpcReference(operation);
    if (!referenceBlock) fail("network-changed");

    // Both adapters are derived from this exact validated snapshot object.
    read = factories.createReadPort(chain);
    submission = factories.createSubmissionPort(chain, referenceBlock);
    if (
      !exactPortProvenance(read, chain, operation.configFingerprint) ||
      !exactPortProvenance(submission, chain, operation.configFingerprint)
    ) {
      fail("network-changed");
    }

    return Object.freeze({ read, submission, referenceBlock });
  } catch (error) {
    cancelPorts({ read, submission });
    if (error instanceof NativeTransferSubmissionError) throw error;
    fail("network-changed");
  }
}

async function beginSubmittingWithCurrentAuthority(
  database: SQLiteDatabase,
  operation: TransactionOperation,
  expectedState: "signed" | "submission-uncertain" | null,
  updatedAt: number,
): Promise<TransactionOperation> {
  let persisted: TransactionOperation | undefined;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const registry = await readEvmChainRegistryInTransaction(transaction);
    const current = registry.chains.find(
      (candidate) => candidate.id === operation.chainId,
    );
    if (
      !current?.enabled ||
      fingerprint(current) !== operation.configFingerprint
    ) {
      fail("network-changed");
    }
    persisted = expectedState
      ? await beginTransactionSubmissionInTransaction(transaction, {
          operationId: operation.operationId,
          expectedState,
          expectedUpdatedAt: operation.updatedAt,
          updatedAt,
        })
      : operation;
  });
  if (!persisted) fail("operation-unavailable");
  return persisted;
}

function bindCancellation(
  signal: AbortSignal | undefined,
  cancel: () => void,
): () => void {
  if (!signal) return () => undefined;
  const listener = () => cancel();
  signal.addEventListener("abort", listener, { once: true });
  if (signal.aborted) cancel();
  return () => signal.removeEventListener("abort", listener);
}

function exactSubmissionHash(
  candidate: unknown,
  expectedHash: string,
): boolean {
  try {
    if (
      !candidate ||
      typeof candidate !== "object" ||
      Array.isArray(candidate)
    ) {
      return false;
    }
    const prototype = Object.getPrototypeOf(candidate);
    const keys = Reflect.ownKeys(candidate);
    if (
      (prototype !== Object.prototype && prototype !== null) ||
      keys.length !== 1 ||
      keys[0] !== "transactionHash"
    ) {
      return false;
    }
    const descriptor = Object.getOwnPropertyDescriptor(
      candidate,
      "transactionHash",
    );
    return (
      descriptor?.enumerable === true &&
      "value" in descriptor &&
      descriptor.value === expectedHash
    );
  } catch {
    return false;
  }
}

function exactRemoteHash(
  candidate: unknown,
  property: "hash" | "transactionHash",
  expectedHash: string,
): boolean | null {
  if (candidate === null) return null;
  try {
    if (
      !candidate ||
      typeof candidate !== "object" ||
      Array.isArray(candidate)
    ) {
      return false;
    }
    const prototype = Object.getPrototypeOf(candidate);
    if (prototype !== Object.prototype && prototype !== null) return false;
    const descriptor = Object.getOwnPropertyDescriptor(candidate, property);
    return (
      descriptor?.enumerable === true &&
      "value" in descriptor &&
      descriptor.value === expectedHash
    );
  } catch {
    return false;
  }
}

async function settleSubmitting(
  database: SQLiteDatabase,
  operation: TransactionOperation,
  state: "submission-uncertain" | "submitted",
  updatedAt: number,
): Promise<TransactionOperation> {
  try {
    return state === "submitted"
      ? await markTransactionSubmitted(database, {
          operationId: operation.operationId,
          expectedUpdatedAt: operation.updatedAt,
          updatedAt,
        })
      : await markTransactionSubmissionUncertain(database, {
          operationId: operation.operationId,
          expectedUpdatedAt: operation.updatedAt,
          updatedAt,
        });
  } catch (error) {
    const current = await readTransactionOperation(
      database,
      operation.operationId,
    );
    if (
      current &&
      (current.state === state ||
        (state === "submission-uncertain" && current.state === "submitted"))
    ) {
      return current;
    }
    throw error;
  }
}

async function loadOperation(
  database: SQLiteDatabase,
  operationId: string,
  expectedState: TransactionOperation["state"],
): Promise<TransactionOperation> {
  const operation = await readTransactionOperation(database, operationId);
  if (
    !operation ||
    operation.state !== expectedState ||
    operation.rawTransaction === null ||
    operation.hash === null
  ) {
    fail("operation-unavailable");
  }
  return operation;
}

async function sendPersistedTransaction(
  database: SQLiteDatabase,
  signed: TransactionOperation,
  expectedState: "signed" | "submission-uncertain",
  factories: NativeTransferSubmissionPorts,
  options: NativeTransferSubmissionOptions,
): Promise<TransactionOperation> {
  const nowMs = options.nowMs ?? Date.now;
  const times = reserveTimes(signed.updatedAt, nowMs);
  const ports = await bindPorts(database, signed, factories);
  const unbind = bindCancellation(options.signal, () => cancelPorts(ports));
  let submitting: TransactionOperation | undefined;
  try {
    if (options.signal?.aborted) fail("cancelled");
    submitting = await beginSubmittingWithCurrentAuthority(
      database,
      signed,
      expectedState,
      times.beginAt,
    );
    if (options.signal?.aborted) fail("cancelled");

    let result: unknown;
    try {
      result = await ports.submission.submitExact({
        rawTransaction: submitting.rawTransaction as string,
        expectedHash: submitting.hash as string,
      });
    } catch {
      fail("submission-uncertain");
    }
    if (
      options.signal?.aborted ||
      !exactSubmissionHash(result, submitting.hash as string)
    ) {
      fail(options.signal?.aborted ? "cancelled" : "submission-uncertain");
    }
    return await settleSubmitting(
      database,
      submitting,
      "submitted",
      times.finishAt,
    );
  } catch (error) {
    if (!submitting) throw error;
    let fallbackFailed = false;
    try {
      const settled = await settleSubmitting(
        database,
        submitting,
        "submission-uncertain",
        times.finishAt,
      );
      if (settled.state === "submitted") return settled;
    } catch {
      // The durable submitting row is recovered to uncertainty at startup.
      fallbackFailed = true;
    }
    if (fallbackFailed) {
      throw new NativeTransferSubmissionError("submission-uncertain");
    }
    if (
      error instanceof NativeTransferSubmissionError &&
      error.code === "cancelled"
    ) {
      throw error;
    }
    throw new NativeTransferSubmissionError("submission-uncertain");
  } finally {
    unbind();
    cancelPorts(ports);
  }
}

/** Broadcasts one exact operation that has durable signed evidence. */
export async function submitSignedTransaction(
  database: SQLiteDatabase,
  operationId: string,
  factories: NativeTransferSubmissionPorts,
  options: NativeTransferSubmissionOptions = {},
): Promise<TransactionOperation> {
  const signed = await loadOperation(database, operationId, "signed");
  return sendPersistedTransaction(
    database,
    signed,
    "signed",
    factories,
    options,
  );
}

/** Explicitly retries only the immutable raw bytes already in the outbox. */
export async function retryUncertainTransaction(
  database: SQLiteDatabase,
  operationId: string,
  factories: NativeTransferSubmissionPorts,
  options: NativeTransferSubmissionOptions = {},
): Promise<TransactionOperation> {
  const uncertain = await loadOperation(
    database,
    operationId,
    "submission-uncertain",
  );
  return sendPersistedTransaction(
    database,
    uncertain,
    "submission-uncertain",
    factories,
    options,
  );
}

/**
 * Looks only for exact hash evidence. Null means "not observed" and returns the
 * operation to uncertainty; receipt status and remote error text are ignored.
 */
export async function reconcileUncertainTransaction(
  database: SQLiteDatabase,
  operationId: string,
  factories: NativeTransferSubmissionPorts,
  options: NativeTransferSubmissionOptions = {},
): Promise<TransactionOperation> {
  const operation = await readTransactionOperation(database, operationId);
  if (
    !operation ||
    (operation.state !== "submission-uncertain" &&
      operation.state !== "submitting") ||
    operation.rawTransaction === null ||
    operation.hash === null
  ) {
    fail("operation-unavailable");
  }
  const times = reserveTimes(operation.updatedAt, options.nowMs ?? Date.now);
  const expectedHash = operation.hash;
  const ports = await bindPorts(database, operation, factories);
  let session: RpcReadSession | undefined;
  const unbind = bindCancellation(options.signal, () => {
    safeClose(session);
    cancelPorts(ports);
  });
  let submitting: TransactionOperation | undefined;
  try {
    if (options.signal?.aborted) fail("cancelled");
    submitting = await beginSubmittingWithCurrentAuthority(
      database,
      operation,
      operation.state === "submission-uncertain"
        ? "submission-uncertain"
        : null,
      times.beginAt,
    );
    if (options.signal?.aborted) fail("cancelled");

    session = await ports.read.openReadSession(RECONCILIATION_METHODS, {
      referenceBlock: ports.referenceBlock,
    });
    const receipt = await session.request("eth_getTransactionReceipt", [
      expectedHash,
    ]);
    if (options.signal?.aborted) fail("cancelled");
    const receiptMatch = exactRemoteHash(
      receipt,
      "transactionHash",
      expectedHash,
    );
    if (receiptMatch === false) fail("reconciliation-uncertain");

    let observed = receiptMatch === true;
    if (!observed) {
      const transaction = await session.request("eth_getTransactionByHash", [
        expectedHash,
      ]);
      if (options.signal?.aborted) fail("cancelled");
      const transactionMatch = exactRemoteHash(
        transaction,
        "hash",
        expectedHash,
      );
      if (transactionMatch === false) fail("reconciliation-uncertain");
      observed = transactionMatch === true;
    }

    return await settleSubmitting(
      database,
      submitting,
      observed ? "submitted" : "submission-uncertain",
      times.finishAt,
    );
  } catch (error) {
    if (!submitting) throw error;
    let fallbackFailed = false;
    try {
      const settled = await settleSubmitting(
        database,
        submitting,
        "submission-uncertain",
        times.finishAt,
      );
      if (settled.state === "submitted") return settled;
    } catch {
      // The durable submitting row is recovered to uncertainty at startup.
      fallbackFailed = true;
    }
    if (fallbackFailed) {
      throw new NativeTransferSubmissionError("reconciliation-uncertain");
    }
    if (
      error instanceof NativeTransferSubmissionError &&
      error.code === "cancelled"
    ) {
      throw error;
    }
    throw new NativeTransferSubmissionError("reconciliation-uncertain");
  } finally {
    unbind();
    safeClose(session);
    cancelPorts(ports);
  }
}
