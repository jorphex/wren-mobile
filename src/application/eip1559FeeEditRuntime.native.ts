import { getRandomBytesAsync } from "expo-crypto";
import type { SQLiteDatabase } from "expo-sqlite";
import { Transaction } from "ethers";

import WrenVaultModule from "../../modules/wren-vault/src/WrenVaultModule";
import { nativeVault } from "../adapters/nativeVault/vault";
import { RpcRouter } from "../adapters/rpc/router";
import { readEvmChainRegistry } from "../adapters/sqlite/chains";
import {
  beginTransactionReview,
  interruptTransactionReview,
  readTransactionOperation,
  type TransactionOperation,
  type TransactionOperationProfile,
} from "../adapters/sqlite/transactionOperations";
import {
  prepareEip1559FeeEdit,
  type Eip1559FeeEditPreparation,
} from "../domain/eip1559FeeEdit";
import { createContractCallSigningRequest } from "../domain/contractCallExecution";
import { createErc20TransferSigningRequest } from "../domain/erc20TransferExecution";
import { createNativeTransferSigningRequest } from "../domain/nativeTransferExecution";
import type { NativeTransferPreflightRequest } from "./nativeTransferPreflight";
import { buildNativeTransferPreflight } from "./nativeTransferPreflight";
import {
  buildAdmittedErc20TransferPreflight,
  type Erc20TransferExecutionInput,
} from "./erc20TransferExecution";
import {
  buildContractCallPreflight,
  type ContractCallPreflightOptions,
} from "./contractCallPreflight";

const OPERATION_ID = /^txop:[0-9a-f]{32}$/u;
const GWEI_SCALE = 1_000_000_000n;
const MAX_DATE = 8_640_000_000_000_000;

export class Eip1559FeeEditRuntimeError extends Error {
  constructor(
    readonly code:
      "unavailable" | "invalid-fees" | "source-changed" | "cancelled",
  ) {
    super(`Fee control failed: ${code}`);
    this.name = "Eip1559FeeEditRuntimeError";
  }
}

export interface Eip1559FeeEditReviewSource {
  readonly operation: TransactionOperation;
  readonly nativeCurrencySymbol: string;
  readonly hasAdditionalNetworkFees: boolean;
  readonly fees: Readonly<{
    readonly maxFeePerGas: bigint;
    readonly maxPriorityFeePerGas: bigint;
  }>;
}

interface PrepareOptions {
  readonly signal?: AbortSignal;
  readonly nowMs?: () => number;
  readonly randomBytes?: (size: number) => Promise<Uint8Array>;
}

function fail(code: Eip1559FeeEditRuntimeError["code"]): never {
  throw new Eip1559FeeEditRuntimeError(code);
}

function active(signal: AbortSignal | undefined): void {
  if (signal?.aborted) fail("cancelled");
}

function now(clock: () => number): number {
  let value: number;
  try {
    value = clock();
  } catch {
    fail("unavailable");
  }
  if (!Number.isSafeInteger(value) || value <= 0 || value > MAX_DATE) {
    fail("unavailable");
  }
  return value;
}

async function requireQualificationCapability(): Promise<void> {
  if (WrenVaultModule.qualificationBuild !== true) fail("unavailable");
  const status = await nativeVault.getStatus();
  if (
    status.qualificationBuild !== true ||
    status.canEditEip1559Fees !== true
  ) {
    fail("unavailable");
  }
}

async function operationId(
  randomBytes: (size: number) => Promise<Uint8Array>,
): Promise<`txop:${string}`> {
  let bytes: Uint8Array;
  try {
    bytes = await randomBytes(16);
  } catch {
    fail("unavailable");
  }
  if (!(bytes instanceof Uint8Array) || bytes.length !== 16)
    fail("unavailable");
  return `txop:${[...bytes]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("")}`;
}

async function rpcForSelectedChain(
  database: SQLiteDatabase,
): Promise<RpcRouter> {
  const chain = (await readEvmChainRegistry(database)).selected;
  return new RpcRouter({ chainId: chain.id, endpoints: chain.rpcEndpoints });
}

function sourceFees(operation: TransactionOperation) {
  let transaction: Transaction;
  try {
    transaction = Transaction.from(operation.unsignedTransaction);
  } catch {
    fail("source-changed");
  }
  if (
    transaction.type !== 2 ||
    transaction.maxFeePerGas === null ||
    transaction.maxPriorityFeePerGas === null
  ) {
    fail("source-changed");
  }
  return Object.freeze({
    maxFeePerGas: transaction.maxFeePerGas,
    maxPriorityFeePerGas: transaction.maxPriorityFeePerGas,
  });
}

async function persistSource(
  database: SQLiteDatabase,
  input: Readonly<{
    operationId: `txop:${string}`;
    profile: TransactionOperationProfile;
    chainId: string;
    configFingerprint: string;
    preflightFingerprint: string;
    signerId: string;
    signerAddress: string;
    unsignedTransaction: string;
    nativeCurrencySymbol: string;
    hasAdditionalNetworkFees: boolean;
    createdAt: number;
  }>,
): Promise<Eip1559FeeEditReviewSource> {
  const operation = await beginTransactionReview(database, {
    ...input,
    updatedAt: input.createdAt,
  });
  return Object.freeze({
    operation,
    nativeCurrencySymbol: input.nativeCurrencySymbol,
    hasAdditionalNetworkFees: input.hasAdditionalNetworkFees,
    fees: sourceFees(operation),
  });
}

/**
 * Persists automatic-fee evidence as a non-signing reviewing source. Closing or
 * changing the composer must interrupt this exact row; only a later fee-edit
 * preparation may atomically retire it for a freshly preflighted successor.
 */
export async function prepareNativeTransferFeeEditSource(
  database: SQLiteDatabase,
  input: NativeTransferPreflightRequest,
  options: PrepareOptions = {},
): Promise<Eip1559FeeEditReviewSource> {
  await requireQualificationCapability();
  active(options.signal);
  const clock = options.nowMs ?? Date.now;
  const rpc = await rpcForSelectedChain(database);
  const cancel = () => rpc.cancelPending();
  options.signal?.addEventListener("abort", cancel, { once: true });
  try {
    const preflight = await buildNativeTransferPreflight(
      database,
      rpc,
      input,
      clock,
    );
    active(options.signal);
    const createdAt = now(clock);
    const id = await operationId(options.randomBytes ?? getRandomBytesAsync);
    const request = createNativeTransferSigningRequest(
      preflight,
      id,
      createdAt,
    );
    return persistSource(database, {
      operationId: id,
      profile: "native-transfer-type2-v1",
      chainId: request.chain.id,
      configFingerprint: request.configFingerprint,
      preflightFingerprint: request.preflightFingerprint,
      signerId: request.signer.id,
      signerAddress: request.signer.address,
      unsignedTransaction: request.transaction.unsignedSerialized,
      nativeCurrencySymbol: request.chain.currency.symbol,
      hasAdditionalNetworkFees:
        request.reviewEvidence.additionalFee !== undefined,
      createdAt,
    });
  } finally {
    options.signal?.removeEventListener("abort", cancel);
    rpc.cancelPending();
  }
}

export async function prepareErc20TransferFeeEditSource(
  database: SQLiteDatabase,
  input: Erc20TransferExecutionInput,
  options: PrepareOptions = {},
): Promise<Eip1559FeeEditReviewSource> {
  await requireQualificationCapability();
  active(options.signal);
  const clock = options.nowMs ?? Date.now;
  const rpc = await rpcForSelectedChain(database);
  const cancel = () => rpc.cancelPending();
  options.signal?.addEventListener("abort", cancel, { once: true });
  try {
    const preflight = await buildAdmittedErc20TransferPreflight(
      database,
      rpc,
      input,
    );
    active(options.signal);
    const createdAt = now(clock);
    const id = await operationId(options.randomBytes ?? getRandomBytesAsync);
    const request = createErc20TransferSigningRequest(preflight, id, createdAt);
    return persistSource(database, {
      operationId: id,
      profile: "erc20-transfer-type2-v1",
      chainId: request.chain.id,
      configFingerprint: request.configFingerprint,
      preflightFingerprint: request.preflightReviewFingerprint,
      signerId: request.signer.id,
      signerAddress: request.signer.address,
      unsignedTransaction: request.transaction.unsignedSerialized,
      nativeCurrencySymbol: request.chain.currency.symbol,
      hasAdditionalNetworkFees:
        request.reviewEvidence.additionalFee !== undefined,
      createdAt,
    });
  } finally {
    options.signal?.removeEventListener("abort", cancel);
    rpc.cancelPending();
  }
}

export async function prepareContractCallFeeEditSource(
  database: SQLiteDatabase,
  authority: unknown,
  params: unknown,
  options: PrepareOptions &
    Pick<ContractCallPreflightOptions, "requestedGasLimit"> = {},
): Promise<Eip1559FeeEditReviewSource> {
  await requireQualificationCapability();
  active(options.signal);
  const clock = options.nowMs ?? Date.now;
  const rpc = await rpcForSelectedChain(database);
  const cancel = () => rpc.cancelPending();
  options.signal?.addEventListener("abort", cancel, { once: true });
  try {
    const preflight = await buildContractCallPreflight(
      database,
      rpc,
      authority,
      params,
      {
        nowMs: clock,
        ...(options.signal ? { signal: options.signal } : {}),
        ...(options.requestedGasLimit !== undefined && {
          requestedGasLimit: options.requestedGasLimit,
        }),
      },
    );
    active(options.signal);
    const createdAt = now(clock);
    const id = await operationId(options.randomBytes ?? getRandomBytesAsync);
    const request = createContractCallSigningRequest(preflight, id, createdAt);
    return persistSource(database, {
      operationId: id,
      profile: "single-contract-call-type2-v1",
      chainId: request.chain.id,
      configFingerprint: request.configFingerprint,
      preflightFingerprint: request.preflightFingerprint,
      signerId: request.signer.id,
      signerAddress: request.signer.address,
      unsignedTransaction: request.transaction.unsignedSerialized,
      nativeCurrencySymbol: request.chain.currency.symbol,
      hasAdditionalNetworkFees:
        request.reviewEvidence.additionalFee?.kind === "op-stack-l1-fee",
      createdAt,
    });
  } finally {
    options.signal?.removeEventListener("abort", cancel);
    rpc.cancelPending();
  }
}

export function gweiToWei(value: unknown): bigint {
  if (
    typeof value !== "string" ||
    !/^(?:0|[1-9][0-9]*)(?:\.[0-9]{1,9})?$/u.test(value)
  ) {
    fail("invalid-fees");
  }
  const [whole = "0", fraction = ""] = value.split(".");
  const wei =
    BigInt(whole) * GWEI_SCALE + BigInt(fraction.padEnd(9, "0") || "0");
  return wei;
}

export function weiToGwei(value: bigint): string {
  if (value < 0n) fail("invalid-fees");
  const whole = value / GWEI_SCALE;
  const fraction = (value % GWEI_SCALE)
    .toString()
    .padStart(9, "0")
    .replace(/0+$/u, "");
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

/** Creates no signing authority; the successor must still pass fresh profile preflight. */
export async function createCurrentEip1559FeeEditPreparation(
  database: SQLiteDatabase,
  sourceOperationId: unknown,
  fees: Readonly<{ maxFeePerGas: bigint; maxPriorityFeePerGas: bigint }>,
  nowMs: () => number = Date.now,
): Promise<Eip1559FeeEditPreparation> {
  await requireQualificationCapability();
  if (
    typeof sourceOperationId !== "string" ||
    !OPERATION_ID.test(sourceOperationId)
  ) {
    fail("source-changed");
  }
  const source = await readTransactionOperation(database, sourceOperationId);
  if (source === null || source.state !== "reviewing") fail("source-changed");
  const observedAtMs = Math.max(now(nowMs), source.updatedAt);
  try {
    return prepareEip1559FeeEdit({
      source: {
        operationId: source.operationId,
        profile: source.profile,
        chainId: source.chainId,
        configFingerprint: source.configFingerprint,
        preflightFingerprint: source.preflightFingerprint,
        signerId: source.signerId,
        signerAddress: source.signerAddress,
        unsignedTransaction: source.unsignedTransaction,
        state: source.state,
        createdAt: source.createdAt,
        updatedAt: source.updatedAt,
      },
      fees,
      observedAtMs,
      expiresAtMs: observedAtMs + 60_000,
    });
  } catch {
    fail("invalid-fees");
  }
}

export async function discardEip1559FeeEditSource(
  database: SQLiteDatabase,
  sourceOperationId: unknown,
  nowMs: () => number = Date.now,
): Promise<void> {
  if (
    typeof sourceOperationId !== "string" ||
    !OPERATION_ID.test(sourceOperationId)
  )
    return;
  const source = await readTransactionOperation(database, sourceOperationId);
  if (source?.state !== "reviewing") return;
  await interruptTransactionReview(database, {
    operationId: source.operationId,
    expectedUpdatedAt: source.updatedAt,
    updatedAt: Math.max(now(nowMs), source.updatedAt + 1),
  });
}
