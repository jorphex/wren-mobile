import type { SQLiteDatabase } from "expo-sqlite";

import { readAccountRegistryInTransaction } from "../adapters/sqlite/accountRegistry";
import { readEvmChainRegistryInTransaction } from "../adapters/sqlite/chains";
import { listCustomErc20DefinitionsInTransaction } from "../adapters/sqlite/customErc20Definitions";
import { computeRpcConfigFingerprint } from "../adapters/rpc/router";
import {
  beginTransactionReview,
  ERC20_TRANSFER_TRANSACTION_PROFILE,
  interruptTransactionReview,
  readTransactionOperation,
  recordSignedTransaction,
} from "../adapters/sqlite/transactionOperations";
import {
  encodeErc20TransferCalldata,
  createErc20TransferPreflightFromCompletedRail,
  type PersistedErc20TokenIdentity,
  type Erc20TransferPreflight,
} from "../domain/erc20TransferPreflight";
import {
  createErc20TransferSigningRequest,
  verifyErc20TransferSigningResult,
  type Erc20TransferSigningAuthorization,
  type Erc20TransferSigningRequest,
} from "../domain/erc20TransferExecution";
import { findReviewedTokenCatalogEntry } from "../domain/reviewedTokenCatalog";
import type { RpcPort, RpcReadSession } from "../ports/rpc";
import { buildContractCallPreflight } from "./contractCallPreflight";

export const ERC20_TRANSFER_EXECUTION_ENABLED: boolean = false;

export class Erc20TransferExecutionError extends Error {
  constructor(
    readonly code:
      | "invalid-request"
      | "token-unavailable"
      | "authority-changed"
      | "rpc-failed"
      | "unavailable",
  ) {
    super(code);
    this.name = "Erc20TransferExecutionError";
  }
}

export interface Erc20TransferExecutionInput {
  readonly signerId: string;
  readonly contractAddress: string;
  readonly recipient: string;
  readonly amountBaseUnits: bigint;
}

export interface Erc20TransferNativePort {
  erc20Transfer(request: Erc20TransferSigningRequest): Promise<unknown>;
}

export interface Erc20TransferExecutionOptions {
  readonly randomBytes: (length: number) => Promise<Uint8Array>;
  readonly nowMs?: () => number;
}

function balanceCall(account: string): `0x${string}` {
  return `0x70a08231${account.slice(2).toLowerCase().padStart(64, "0")}`;
}

function parseBalance(value: unknown): bigint {
  if (typeof value !== "string" || !/^0x[0-9a-f]{64}$/.test(value)) {
    throw new Erc20TransferExecutionError("rpc-failed");
  }
  return BigInt(value);
}

async function selectedToken(
  database: SQLiteDatabase,
  rpc: RpcPort,
  input: Erc20TransferExecutionInput,
): Promise<{
  readonly signerAddress: string;
  readonly chainId: "eip155:1" | "eip155:11155111";
  readonly token: PersistedErc20TokenIdentity;
}> {
  let result:
    | {
        readonly signerAddress: string;
        readonly chainId: "eip155:1" | "eip155:11155111";
        readonly token: PersistedErc20TokenIdentity;
      }
    | undefined;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const account = (await readAccountRegistryInTransaction(transaction))
      .selected;
    const chains = await readEvmChainRegistryInTransaction(transaction);
    if (
      !account ||
      account.type === "watch" ||
      account.id !== input.signerId ||
      (chains.selected.id !== "eip155:1" &&
        chains.selected.id !== "eip155:11155111")
    )
      throw new Erc20TransferExecutionError("authority-changed");
    const configFingerprint = computeRpcConfigFingerprint({
      chainId: chains.selected.id,
      endpoints: chains.selected.rpcEndpoints,
    });
    if (
      rpc.getChainId() !== chains.selected.id ||
      rpc.getConfigFingerprint() !== configFingerprint
    ) {
      throw new Erc20TransferExecutionError("authority-changed");
    }
    const customs = await listCustomErc20DefinitionsInTransaction(transaction);
    const custom = customs.find(
      (entry) =>
        entry.observation.definition.chainId === chains.selected.id &&
        entry.observation.definition.contractAddress.toLowerCase() ===
          input.contractAddress.toLowerCase(),
    );
    if (custom) {
      if (custom.observation.configFingerprint !== configFingerprint) {
        throw new Erc20TransferExecutionError("authority-changed");
      }
      result = Object.freeze({
        signerAddress: account.address,
        chainId: chains.selected.id,
        token: Object.freeze({
          source: "custom" as const,
          chainId: chains.selected.id,
          contractAddress: custom.observation.definition.contractAddress,
          decimals: custom.observation.definition.decimals,
          evidenceFingerprint: custom.observation.evidenceFingerprint,
          updatedAtMs: custom.updatedAtMs,
        }),
      });
      return;
    }
    const catalog = findReviewedTokenCatalogEntry(
      chains.selected.id,
      input.contractAddress,
    );
    if (!catalog) throw new Erc20TransferExecutionError("token-unavailable");
    result = Object.freeze({
      signerAddress: account.address,
      chainId: chains.selected.id,
      token: Object.freeze({
        source: "reviewed-catalog" as const,
        chainId: chains.selected.id,
        contractAddress: catalog.definition.contractAddress,
        decimals: catalog.definition.decimals,
        catalogRevision: catalog.catalogRevision,
        catalogSource: catalog.catalogSource,
      }),
    });
  });
  if (!result) throw new Erc20TransferExecutionError("authority-changed");
  return result;
}

async function tokenBalances(
  rpc: RpcPort,
  token: PersistedErc20TokenIdentity,
  account: string,
  anchor: Readonly<{ number: bigint; hash: string }>,
): Promise<Readonly<{ anchored: bigint; pending: bigint; after: bigint }>> {
  let session: RpcReadSession | undefined;
  try {
    session = await rpc.openReadSession(["eth_call", "eth_getBlockByNumber"]);
    const call = Object.freeze({
      to: token.contractAddress,
      data: balanceCall(account),
    });
    const selector = Object.freeze({
      blockHash: anchor.hash,
      requireCanonical: true,
    });
    const [anchored, pending] = await Promise.all([
      session.request("eth_call", [call, selector]),
      session.request("eth_call", [call, "pending"]),
    ]);
    const current = await session.request("eth_getBlockByNumber", [
      `0x${anchor.number.toString(16)}`,
      false,
    ]);
    if (
      !current ||
      typeof current !== "object" ||
      Array.isArray(current) ||
      Object.getOwnPropertyDescriptor(current, "hash")?.value !== anchor.hash
    )
      throw new Erc20TransferExecutionError("rpc-failed");
    return Object.freeze({
      anchored: parseBalance(anchored),
      pending: parseBalance(pending),
      after: 0n,
    });
  } catch (error) {
    if (error instanceof Erc20TransferExecutionError) throw error;
    throw new Erc20TransferExecutionError("rpc-failed");
  } finally {
    session?.close();
  }
}

/**
 * Production-owned builder seam. The capability is intentionally dormant, so
 * it rejects before reading authority, opening RPC, writing an outbox row, or
 * crossing the native boundary. This keeps WC/generic contract-call requests
 * outside ERC-20 execution intake until native provenance-union admission is
 * complete.
 */
export async function buildProductionErc20TransferPreflight(
  database: SQLiteDatabase,
  rpc: RpcPort,
  input: Erc20TransferExecutionInput,
  qualificationBuild = false,
): Promise<Erc20TransferPreflight> {
  if (
    ERC20_TRANSFER_EXECUTION_ENABLED !== true &&
    qualificationBuild !== true
  ) {
    throw new Erc20TransferExecutionError("unavailable");
  }
  return buildAdmittedErc20TransferPreflight(database, rpc, input);
}

/** Testable post-admission builder; production reaches it only through false gate. */
export async function buildAdmittedErc20TransferPreflight(
  database: SQLiteDatabase,
  rpc: RpcPort,
  input: Erc20TransferExecutionInput,
): Promise<Erc20TransferPreflight> {
  if (
    !input ||
    typeof input !== "object" ||
    typeof input.amountBaseUnits !== "bigint" ||
    input.amountBaseUnits <= 0n
  ) {
    throw new Erc20TransferExecutionError("invalid-request");
  }
  const initial = await selectedToken(database, rpc, input);
  const data = encodeErc20TransferCalldata({
    recipient: input.recipient,
    amount: input.amountBaseUnits,
  });
  const now = Date.now();
  const authority = Object.freeze({
    requestIdentity: "erc20-transfer",
    approvedChainId: initial.chainId,
    approvedAccount: initial.signerAddress,
    expiresAt: Math.floor(now / 1000) + 60,
  });
  const params = Object.freeze([
    Object.freeze({
      version: "2.0.0",
      chainId: `0x${BigInt(initial.chainId.slice(7)).toString(16)}`,
      atomicRequired: false,
      from: initial.signerAddress,
      calls: Object.freeze([
        Object.freeze({
          to: initial.token.contractAddress,
          value: "0x0",
          data,
        }),
      ]),
    }),
  ]);
  const rail = await buildContractCallPreflight(
    database,
    rpc,
    authority,
    params,
    { nowMs: () => now },
  );
  const balances = await tokenBalances(
    rpc,
    initial.token,
    initial.signerAddress,
    rail.evidence.block,
  );
  if (
    balances.anchored < input.amountBaseUnits ||
    balances.pending < input.amountBaseUnits
  ) {
    throw new Erc20TransferExecutionError("rpc-failed");
  }
  const final = await selectedToken(database, rpc, input);
  if (
    final.signerAddress !== initial.signerAddress ||
    JSON.stringify(final.token) !== JSON.stringify(initial.token)
  ) {
    throw new Erc20TransferExecutionError("authority-changed");
  }
  return createErc20TransferPreflightFromCompletedRail({
    token: initial.token,
    transfer: { recipient: input.recipient, amount: input.amountBaseUnits },
    tokenBalance: {
      ...balances,
      after: balances.pending - input.amountBaseUnits,
    },
    rail,
  });
}

/** Independent JS admission; it must stay literal false until native is ready. */
export async function executeProductionErc20Transfer(
  database: SQLiteDatabase,
  rpc: RpcPort,
  native: Erc20TransferNativePort,
  input: Erc20TransferExecutionInput,
  options: Erc20TransferExecutionOptions & {
    readonly qualificationBuild: boolean;
  },
): Promise<Erc20TransferSigningAuthorization> {
  if (
    ERC20_TRANSFER_EXECUTION_ENABLED !== true &&
    options.qualificationBuild !== true
  ) {
    throw new Erc20TransferExecutionError("unavailable");
  }
  return executeAdmittedErc20Transfer(database, rpc, native, input, options);
}

function now(nowMs: () => number): number {
  const value = nowMs();
  if (!Number.isSafeInteger(value) || value <= 0)
    throw new Erc20TransferExecutionError("invalid-request");
  return value;
}

async function operationId(
  randomBytes: Erc20TransferExecutionOptions["randomBytes"],
): Promise<`txop:${string}`> {
  let value: Uint8Array;
  try {
    value = await randomBytes(16);
  } catch {
    throw new Erc20TransferExecutionError("invalid-request");
  }
  if (!(value instanceof Uint8Array) || value.length !== 16)
    throw new Erc20TransferExecutionError("invalid-request");
  return `txop:${[...value].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

/**
 * Full dormant execution path, independently injectable for tests. Production
 * callers must use `executeProductionErc20Transfer`, whose literal-false gate
 * rejects before this builder, the durable outbox, or native signing.
 */
export async function executeAdmittedErc20Transfer(
  database: SQLiteDatabase,
  rpc: RpcPort,
  native: Erc20TransferNativePort,
  input: Erc20TransferExecutionInput,
  options: Erc20TransferExecutionOptions,
): Promise<Erc20TransferSigningAuthorization> {
  const clock = options.nowMs ?? Date.now;
  const preflight = await buildAdmittedErc20TransferPreflight(
    database,
    rpc,
    input,
  );
  const createdAt = now(clock);
  const id = await operationId(options.randomBytes);
  if (await readTransactionOperation(database, id))
    throw new Erc20TransferExecutionError("authority-changed");
  const request = createErc20TransferSigningRequest(preflight, id, createdAt);
  const reviewing = await beginTransactionReview(database, {
    operationId: id,
    profile: ERC20_TRANSFER_TRANSACTION_PROFILE,
    chainId: request.chain.id,
    configFingerprint: request.configFingerprint,
    preflightFingerprint: request.preflightReviewFingerprint,
    signerId: request.signer.id,
    signerAddress: request.signer.address,
    unsignedTransaction: request.transaction.unsignedSerialized,
    createdAt,
    updatedAt: createdAt,
  });
  const updatedAt = Math.max(now(clock), reviewing.updatedAt + 1);
  let result: Erc20TransferSigningAuthorization;
  try {
    result = verifyErc20TransferSigningResult(
      request,
      await native.erc20Transfer(request),
      clock,
    );
  } catch (error) {
    await interruptTransactionReview(database, {
      operationId: id,
      expectedUpdatedAt: reviewing.updatedAt,
      updatedAt,
    });
    throw error;
  }
  if (result.outcome !== "signed") {
    await interruptTransactionReview(database, {
      operationId: id,
      expectedUpdatedAt: reviewing.updatedAt,
      updatedAt,
    });
    return result;
  }
  await recordSignedTransaction(database, {
    operationId: id,
    expectedUpdatedAt: reviewing.updatedAt,
    rawTransaction: result.rawTransaction,
    hash: result.transactionHash,
    updatedAt,
  });
  return result;
}
