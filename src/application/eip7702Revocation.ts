import type { SQLiteDatabase } from "expo-sqlite";
import { keccak256 } from "ethers";

import { computeRpcConfigFingerprint } from "../adapters/rpc/router";
import { readAccountRegistryInTransaction } from "../adapters/sqlite/accountRegistry";
import { readEvmChainRegistryInTransaction } from "../adapters/sqlite/chains";
import {
  beginTransactionReview,
  EIP7702_REVOCATION_TRANSACTION_PROFILE,
  interruptTransactionReview,
  readTransactionOperation,
  recordSignedTransaction,
} from "../adapters/sqlite/transactionOperations";
import type { SecretAccount } from "../domain/account";
import type { EvmChainConfig } from "../domain/chain";
import {
  createEip7702RevocationPreflight,
  createEip7702RevocationSigningRequest,
  EIP7702_REVOCATION_INTRINSIC_GAS,
  verifyEip7702RevocationSigningResult,
  type Eip7702RevocationPreflight,
  type Eip7702RevocationSigningAuthorization,
  type Eip7702RevocationSigningRequest,
} from "../domain/eip7702Revocation";
import { parseEip7702AccountCode } from "../domain/eip7702Awareness";
import {
  deriveEip1559FeeInput,
  parseCanonicalEthereumQuantity,
} from "../domain/nativeTransferPreflight";
import type { RpcPort, RpcReadSession } from "../ports/rpc";

export const EIP7702_REVOCATION_EXECUTION_ENABLED: boolean = false;
const RPC_METHODS = Object.freeze([
  "eth_getBlockByNumber",
  "eth_getBalance",
  "eth_getTransactionCount",
  "eth_getCode",
  "eth_feeHistory",
  "eth_call",
  "eth_chainId",
]);
const HASH = /^0x[0-9a-f]{64}$/;
const DATA = /^0x(?:[0-9a-f]{2})*$/;
const MAX_CODE_BYTES = 64 * 1024;
const GAS_LIMIT = EIP7702_REVOCATION_INTRINSIC_GAS + 9_000n;

export class Eip7702RevocationExecutionError extends Error {
  constructor(
    readonly code:
      | "unavailable"
      | "invalid-request"
      | "signer-unavailable"
      | "network-changed"
      | "not-delegated"
      | "evidence-changed"
      | "insufficient-balance"
      | "cancelled"
      | "rpc-failed",
  ) {
    super(`EIP-7702 revocation execution failed: ${code}`);
    this.name = "Eip7702RevocationExecutionError";
  }
}

export interface Eip7702RevocationNativePort {
  readonly eip7702Revocation: (
    request: Eip7702RevocationSigningRequest,
  ) => Promise<unknown>;
}

export interface Eip7702RevocationExecutionOptions {
  readonly randomBytes: (length: number) => Promise<Uint8Array>;
  readonly qualificationBuild: boolean;
  readonly target: Readonly<{
    readonly accountId: string;
    readonly address: string;
  }>;
  readonly signal?: AbortSignal;
  readonly nowMs?: () => number;
}

interface Authority {
  readonly signer: SecretAccount;
  readonly chain: EvmChainConfig;
}

interface Block {
  readonly number: bigint;
  readonly numberHex: string;
  readonly hash: `0x${string}`;
  readonly baseFeePerGas: string;
}

function fail(code: Eip7702RevocationExecutionError["code"]): never {
  throw new Eip7702RevocationExecutionError(code);
}

function cancelled(signal?: AbortSignal): void {
  if (signal?.aborted) fail("cancelled");
}

function quantity(value: unknown): bigint {
  try {
    return parseCanonicalEthereumQuantity(value);
  } catch {
    return fail("rpc-failed");
  }
}

function data(value: unknown): `0x${string}` {
  if (
    typeof value !== "string" ||
    value.length > MAX_CODE_BYTES * 2 + 2 ||
    !DATA.test(value)
  ) {
    fail("rpc-failed");
  }
  return value.toLowerCase() as `0x${string}`;
}

function block(value: unknown): Block {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    fail("rpc-failed");
  }
  const record = value as Record<string, unknown>;
  const number = quantity(record.number);
  if (typeof record.hash !== "string" || !HASH.test(record.hash)) {
    fail("rpc-failed");
  }
  quantity(record.baseFeePerGas);
  return Object.freeze({
    number,
    numberHex: `0x${number.toString(16)}`,
    hash: record.hash as `0x${string}`,
    baseFeePerGas: record.baseFeePerGas as string,
  });
}

function configFingerprint(chain: EvmChainConfig): `0x${string}` {
  return computeRpcConfigFingerprint({
    chainId: chain.id,
    endpoints: chain.rpcEndpoints,
  }) as `0x${string}`;
}

function sameAuthority(left: Authority, right: Authority): boolean {
  return (
    JSON.stringify(left.signer) === JSON.stringify(right.signer) &&
    JSON.stringify(left.chain) === JSON.stringify(right.chain)
  );
}

async function authority(
  database: SQLiteDatabase,
  expected?: Authority,
): Promise<Authority> {
  let result: Authority | undefined;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const [accounts, chains] = await Promise.all([
      readAccountRegistryInTransaction(transaction),
      readEvmChainRegistryInTransaction(transaction),
    ]);
    if (!accounts.selected || accounts.selected.type === "watch") {
      fail("signer-unavailable");
    }
    if (
      chains.selected.id !== "eip155:1" &&
      chains.selected.id !== "eip155:11155111"
    ) {
      fail("network-changed");
    }
    result = Object.freeze({
      signer: accounts.selected,
      chain: chains.selected,
    });
  });
  if (!result) fail("signer-unavailable");
  if (expected && !sameAuthority(result, expected)) fail("evidence-changed");
  return result;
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

async function requireAnchor(
  session: RpcReadSession,
  expected: Block,
  signal?: AbortSignal,
) {
  const current = block(
    await request(
      session,
      "eth_getBlockByNumber",
      [expected.numberHex, false],
      signal,
    ),
  );
  if (current.number !== expected.number || current.hash !== expected.hash) {
    fail("evidence-changed");
  }
}

function now(clock: () => number): number {
  const value = clock();
  if (!Number.isSafeInteger(value) || value <= 0) fail("invalid-request");
  return value;
}

/**
 * Builds the exact short-lived evidence for one selected-account self-revocation.
 * The state-override `eth_call` proves the zero-value self-call after the
 * account code is cleared. Authorization processing is independently enforced
 * by the type-4 parser and post-receipt code-clearance check.
 */
export async function buildAdmittedEip7702RevocationPreflight(
  database: SQLiteDatabase,
  rpc: RpcPort,
  options: Readonly<{
    target: Eip7702RevocationExecutionOptions["target"];
    signal?: AbortSignal;
    nowMs?: () => number;
  }>,
): Promise<Eip7702RevocationPreflight> {
  const clock = options.nowMs ?? Date.now;
  const observedAtMs = now(clock);
  cancelled(options.signal);
  const initial = await authority(database);
  if (
    initial.signer.id !== options.target.accountId ||
    initial.signer.address !== options.target.address
  ) {
    fail("signer-unavailable");
  }
  const fingerprint = configFingerprint(initial.chain);
  if (
    rpc.getChainId() !== initial.chain.id ||
    rpc.getConfigFingerprint() !== fingerprint
  ) {
    fail("network-changed");
  }
  let session: RpcReadSession | undefined;
  const close = () => session?.close();
  options.signal?.addEventListener("abort", close, { once: true });
  try {
    session = await rpc.openReadSession(RPC_METHODS);
    const anchor = block(
      await request(
        session,
        "eth_getBlockByNumber",
        ["latest", false],
        options.signal,
      ),
    );
    const selector = Object.freeze({
      blockHash: anchor.hash,
      requireCanonical: true,
    });
    const signer = initial.signer.address;
    const authorityCode = data(
      await request(session, "eth_getCode", [signer, selector], options.signal),
    );
    const parsed = parseEip7702AccountCode(authorityCode);
    if (parsed.kind !== "delegated") fail("not-delegated");
    const delegateCode = data(
      await request(
        session,
        "eth_getCode",
        [parsed.delegate, selector],
        options.signal,
      ),
    );
    const anchoredBalance = quantity(
      await request(
        session,
        "eth_getBalance",
        [signer, selector],
        options.signal,
      ),
    );
    const pendingBalance = quantity(
      await request(
        session,
        "eth_getBalance",
        [signer, "pending"],
        options.signal,
      ),
    );
    const anchoredNonce = quantity(
      await request(
        session,
        "eth_getTransactionCount",
        [signer, selector],
        options.signal,
      ),
    );
    const pendingNonce = quantity(
      await request(
        session,
        "eth_getTransactionCount",
        [signer, "pending"],
        options.signal,
      ),
    );
    if (anchoredNonce !== pendingNonce) fail("evidence-changed");
    const fee = deriveEip1559FeeInput(
      await request(
        session,
        "eth_feeHistory",
        ["0x14", anchor.numberHex, [10, 60]],
        options.signal,
      ),
      anchor.numberHex,
      anchor.baseFeePerGas,
    );
    const maxFeePerGas = quantity(fee.maxFeePerGas);
    const maxPriorityFeePerGas = quantity(fee.maxPriorityFeePerGas);
    if (
      (anchoredBalance < pendingBalance ? anchoredBalance : pendingBalance) <
      GAS_LIMIT * maxFeePerGas
    ) {
      fail("insufficient-balance");
    }
    data(
      await request(
        session,
        "eth_call",
        [
          Object.freeze({
            from: signer,
            to: signer,
            value: "0x0",
            data: "0x",
            gas: `0x${GAS_LIMIT.toString(16)}`,
            maxFeePerGas: fee.maxFeePerGas,
            maxPriorityFeePerGas: fee.maxPriorityFeePerGas,
            nonce: `0x${anchoredNonce.toString(16)}`,
            type: "0x2",
          }),
          selector,
          Object.freeze({
            [signer]: Object.freeze({ code: "0x" }),
          }),
        ],
        options.signal,
      ),
    );
    await requireAnchor(session, anchor, options.signal);
    const finalCode = data(
      await request(session, "eth_getCode", [signer, selector], options.signal),
    );
    const finalDelegateCode = data(
      await request(
        session,
        "eth_getCode",
        [parsed.delegate, selector],
        options.signal,
      ),
    );
    const finalNonce = quantity(
      await request(
        session,
        "eth_getTransactionCount",
        [signer, "pending"],
        options.signal,
      ),
    );
    const finalChain = quantity(
      await request(session, "eth_chainId", [], options.signal),
    );
    if (
      finalCode !== authorityCode ||
      finalDelegateCode !== delegateCode ||
      finalNonce !== anchoredNonce ||
      finalChain !== BigInt(initial.chain.id.slice("eip155:".length))
    ) {
      fail("evidence-changed");
    }
    await requireAnchor(session, anchor, options.signal);
    await authority(database, initial);
    cancelled(options.signal);
    const evaluatedAtMs = now(clock);
    if (evaluatedAtMs < observedAtMs) fail("invalid-request");
    return createEip7702RevocationPreflight({
      signer: initial.signer,
      chain: initial.chain,
      configFingerprint: fingerprint,
      anchorNumber: anchor.number,
      anchorHash: anchor.hash,
      authorityCode,
      delegateCode,
      anchoredBalance,
      pendingBalance,
      nonce: anchoredNonce,
      gasLimit: GAS_LIMIT,
      maxFeePerGas,
      maxPriorityFeePerGas,
      simulationSucceeded: true,
      observedAtMs: evaluatedAtMs,
      expiresAtMs: evaluatedAtMs + 60_000,
    });
  } catch (error) {
    if (error instanceof Eip7702RevocationExecutionError) throw error;
    if (options.signal?.aborted) fail("cancelled");
    return fail("rpc-failed");
  } finally {
    options.signal?.removeEventListener("abort", close);
    session?.close();
  }
}

async function operationId(
  randomBytes: Eip7702RevocationExecutionOptions["randomBytes"],
): Promise<`txop:${string}`> {
  const bytes = await randomBytes(16);
  if (!(bytes instanceof Uint8Array) || bytes.length !== 16) {
    fail("invalid-request");
  }
  return `txop:${[...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

async function revalidateSignedEvidence(
  database: SQLiteDatabase,
  rpc: RpcPort,
  preflight: Eip7702RevocationPreflight,
  signal?: AbortSignal,
): Promise<void> {
  const expected: Authority = {
    signer: preflight.signer,
    chain: preflight.chain,
  };
  await authority(database, expected);
  if (
    rpc.getChainId() !== preflight.chain.id ||
    rpc.getConfigFingerprint() !== preflight.evidence.configFingerprint
  ) {
    fail("network-changed");
  }
  let session: RpcReadSession | undefined;
  const close = () => session?.close();
  signal?.addEventListener("abort", close, { once: true });
  try {
    session = await rpc.openReadSession(RPC_METHODS);
    const anchor = block(
      await request(session, "eth_getBlockByNumber", ["latest", false], signal),
    );
    const selector = Object.freeze({
      blockHash: anchor.hash,
      requireCanonical: true,
    });
    const signer = preflight.signer.address;
    const authorityCode = data(
      await request(session, "eth_getCode", [signer, selector], signal),
    );
    const parsed = parseEip7702AccountCode(authorityCode);
    if (
      parsed.kind !== "delegated" ||
      parsed.delegate !== preflight.evidence.currentDelegate
    ) {
      fail("evidence-changed");
    }
    const delegateCode = data(
      await request(
        session,
        "eth_getCode",
        [parsed.delegate, selector],
        signal,
      ),
    );
    const pendingNonce = quantity(
      await request(
        session,
        "eth_getTransactionCount",
        [signer, "pending"],
        signal,
      ),
    );
    const pendingBalance = quantity(
      await request(session, "eth_getBalance", [signer, "pending"], signal),
    );
    const chainId = quantity(await request(session, "eth_chainId", [], signal));
    if (
      keccak256(delegateCode) !== preflight.evidence.delegateCodeHash ||
      pendingNonce !== preflight.transaction.nonce ||
      pendingBalance < preflight.evidence.maximumNativeFee ||
      chainId !== preflight.transaction.chainId
    ) {
      fail("evidence-changed");
    }
    await requireAnchor(session, anchor, signal);
    await authority(database, expected);
    cancelled(signal);
  } catch (error) {
    if (error instanceof Eip7702RevocationExecutionError) throw error;
    if (signal?.aborted) fail("cancelled");
    return fail("rpc-failed");
  } finally {
    signal?.removeEventListener("abort", close);
    session?.close();
  }
}

export async function executeAdmittedEip7702Revocation(
  database: SQLiteDatabase,
  rpc: RpcPort,
  native: Eip7702RevocationNativePort,
  options: Eip7702RevocationExecutionOptions,
): Promise<Eip7702RevocationSigningAuthorization> {
  const clock = options.nowMs ?? Date.now;
  const preflight = await buildAdmittedEip7702RevocationPreflight(
    database,
    rpc,
    {
      target: options.target,
      ...(options.signal ? { signal: options.signal } : {}),
      nowMs: clock,
    },
  );
  const id = await operationId(options.randomBytes);
  if (await readTransactionOperation(database, id)) fail("invalid-request");
  const createdAt = now(clock);
  const request = createEip7702RevocationSigningRequest(
    preflight,
    id,
    createdAt,
  );
  const reviewing = await beginTransactionReview(database, {
    operationId: id,
    profile: EIP7702_REVOCATION_TRANSACTION_PROFILE,
    chainId: request.chain.id,
    configFingerprint: request.configFingerprint,
    preflightFingerprint: request.preflightFingerprint,
    signerId: request.signer.id,
    signerAddress: request.signer.address,
    unsignedTransaction: request.transaction.templateSerialized,
    createdAt,
    updatedAt: createdAt,
  });
  const updatedAt = Math.max(now(clock), reviewing.updatedAt + 1);
  try {
    const result = verifyEip7702RevocationSigningResult(
      request,
      await native.eip7702Revocation(request),
      clock,
    );
    if (result.outcome !== "signed") {
      await interruptTransactionReview(database, {
        operationId: id,
        expectedUpdatedAt: reviewing.updatedAt,
        updatedAt,
      });
      return result;
    }
    await revalidateSignedEvidence(database, rpc, preflight, options.signal);
    await recordSignedTransaction(database, {
      operationId: id,
      expectedUpdatedAt: reviewing.updatedAt,
      rawTransaction: result.rawTransaction,
      hash: result.transactionHash,
      updatedAt,
    });
    return result;
  } catch (error) {
    await interruptTransactionReview(database, {
      operationId: id,
      expectedUpdatedAt: reviewing.updatedAt,
      updatedAt,
    }).catch(() => undefined);
    throw error;
  }
}

/** Rejects before DB/RPC/native while the distribution gate remains false. */
export async function executeProductionEip7702Revocation(
  database: SQLiteDatabase,
  rpc: RpcPort,
  native: Eip7702RevocationNativePort,
  options: Eip7702RevocationExecutionOptions,
): Promise<Eip7702RevocationSigningAuthorization> {
  if (
    EIP7702_REVOCATION_EXECUTION_ENABLED !== true &&
    options.qualificationBuild !== true
  ) {
    fail("unavailable");
  }
  return executeAdmittedEip7702Revocation(database, rpc, native, options);
}
