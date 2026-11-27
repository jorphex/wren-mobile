import type { SQLiteDatabase } from "expo-sqlite";

import { computeRpcConfigFingerprint, RpcRouter } from "../adapters/rpc/router";
import { readEvmChainRegistry } from "../adapters/sqlite/chains";
import {
  readTransactionOperation,
  transactionRpcReference,
} from "../adapters/sqlite/transactionOperations";
import {
  createEip7702ClearanceEvidence,
  type Eip7702ClearanceEvidence,
} from "../domain/eip7702Clearance";
import type { RpcPort, RpcReadSession } from "../ports/rpc";

const METHODS = Object.freeze([
  "eth_getTransactionReceipt",
  "eth_getBlockByNumber",
  "eth_getCode",
  "eth_chainId",
]);
const HASH = /^0x[0-9a-f]{64}$/;
const QUANTITY = /^0x(?:0|[1-9a-f][0-9a-f]*)$/;

export class Eip7702ClearanceReadError extends Error {
  constructor(
    readonly code:
      | "unavailable"
      | "not-included"
      | "network-changed"
      | "cancelled"
      | "rpc-failed",
  ) {
    super(`EIP-7702 clearance read failed: ${code}`);
    this.name = "Eip7702ClearanceReadError";
  }
}

function fail(code: Eip7702ClearanceReadError["code"]): never {
  throw new Eip7702ClearanceReadError(code);
}

function cancelled(signal?: AbortSignal) {
  if (signal?.aborted) fail("cancelled");
}

function requiredField(record: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(record, key);
  if (!descriptor?.enumerable || !("value" in descriptor)) fail("rpc-failed");
  return descriptor.value;
}

function receipt(value: unknown, expectedHash: string) {
  if (value === null) fail("not-included");
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    fail("rpc-failed");
  }
  const transactionHash = requiredField(value, "transactionHash");
  const blockHash = requiredField(value, "blockHash");
  const blockNumber = requiredField(value, "blockNumber");
  const status = requiredField(value, "status");
  if (
    transactionHash !== expectedHash ||
    typeof blockHash !== "string" ||
    !HASH.test(blockHash) ||
    typeof blockNumber !== "string" ||
    !QUANTITY.test(blockNumber) ||
    (status !== "0x0" && status !== "0x1")
  ) {
    fail("rpc-failed");
  }
  return Object.freeze({ transactionHash, blockHash, blockNumber, status });
}

function blockHash(value: unknown): string {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    fail("rpc-failed");
  }
  const hash = requiredField(value, "hash");
  if (typeof hash !== "string" || !HASH.test(hash)) fail("rpc-failed");
  return hash;
}

async function request(
  session: RpcReadSession,
  method: string,
  params: readonly unknown[],
  signal?: AbortSignal,
) {
  cancelled(signal);
  const result = await session.request(method, params);
  cancelled(signal);
  return result;
}

/**
 * Reads code at the exact canonical receipt block. No receipt outcome is ever
 * promoted to delegation clearance without this independent empty-code proof.
 */
export async function readEip7702RevocationClearance(
  database: SQLiteDatabase,
  operationId: string,
  rpc: RpcPort,
  options: Readonly<{ signal?: AbortSignal }> = {},
): Promise<Eip7702ClearanceEvidence> {
  const operation = await readTransactionOperation(database, operationId);
  if (
    !operation ||
    operation.profile !== "eip7702-self-revocation-type4-v1" ||
    operation.state !== "submitted" ||
    !operation.hash
  ) {
    fail("unavailable");
  }
  const referenceBlock = transactionRpcReference(operation);
  if (!referenceBlock) fail("unavailable");
  const registry = await readEvmChainRegistry(database);
  const chain = registry.chains.find(
    (candidate) => candidate.id === operation.chainId,
  );
  if (!chain?.enabled) fail("unavailable");
  const fingerprint = computeRpcConfigFingerprint({
    chainId: chain.id,
    endpoints: chain.rpcEndpoints,
  });
  if (
    fingerprint !== operation.configFingerprint ||
    rpc.getChainId() !== chain.id ||
    rpc.getConfigFingerprint() !== fingerprint
  ) {
    fail("network-changed");
  }
  let session: RpcReadSession | undefined;
  const close = () => session?.close();
  options.signal?.addEventListener("abort", close, { once: true });
  try {
    session = await rpc.openReadSession(METHODS, { referenceBlock });
    const included = receipt(
      await request(
        session,
        "eth_getTransactionReceipt",
        [operation.hash],
        options.signal,
      ),
      operation.hash,
    );
    const canonicalHash = blockHash(
      await request(
        session,
        "eth_getBlockByNumber",
        [included.blockNumber, false],
        options.signal,
      ),
    );
    if (canonicalHash !== included.blockHash) fail("not-included");
    const authorityCode = await request(
      session,
      "eth_getCode",
      [
        operation.signerAddress,
        { blockHash: included.blockHash, requireCanonical: true },
      ],
      options.signal,
    );
    const chainId = await request(session, "eth_chainId", [], options.signal);
    if (
      chainId !== `0x${BigInt(operation.chainId.slice(7)).toString(16)}` ||
      blockHash(
        await request(
          session,
          "eth_getBlockByNumber",
          [included.blockNumber, false],
          options.signal,
        ),
      ) !== included.blockHash
    ) {
      fail("network-changed");
    }
    const finalOperation = await readTransactionOperation(
      database,
      operation.operationId,
    );
    const finalRegistry = await readEvmChainRegistry(database);
    const finalChain = finalRegistry.chains.find(
      (candidate) => candidate.id === operation.chainId,
    );
    if (
      !finalOperation ||
      finalOperation.updatedAt !== operation.updatedAt ||
      finalOperation.hash !== operation.hash ||
      finalOperation.state !== "submitted" ||
      !finalChain?.enabled ||
      computeRpcConfigFingerprint({
        chainId: finalChain.id,
        endpoints: finalChain.rpcEndpoints,
      }) !== fingerprint
    ) {
      fail("network-changed");
    }
    cancelled(options.signal);
    return createEip7702ClearanceEvidence({
      receiptStatus: included.status,
      transactionHash: included.transactionHash,
      blockNumber: included.blockNumber,
      blockHash: included.blockHash,
      authorityCode,
    });
  } catch (error) {
    if (error instanceof Eip7702ClearanceReadError) throw error;
    if (options.signal?.aborted) fail("cancelled");
    return fail("rpc-failed");
  } finally {
    options.signal?.removeEventListener("abort", close);
    session?.close();
  }
}

export async function readProductionEip7702RevocationClearance(
  database: SQLiteDatabase,
  operationId: string,
  options: Readonly<{ signal?: AbortSignal }> = {},
): Promise<Eip7702ClearanceEvidence> {
  const operation = await readTransactionOperation(database, operationId);
  if (!operation || operation.profile !== "eip7702-self-revocation-type4-v1") {
    fail("unavailable");
  }
  const registry = await readEvmChainRegistry(database);
  const chain = registry.chains.find(
    (candidate) => candidate.id === operation.chainId,
  );
  if (!chain?.enabled) fail("unavailable");
  const rpc = new RpcRouter({
    chainId: chain.id,
    endpoints: chain.rpcEndpoints,
  });
  try {
    return await readEip7702RevocationClearance(
      database,
      operation.operationId,
      rpc,
      options,
    );
  } finally {
    rpc.cancelPending();
  }
}
