import type { SQLiteDatabase } from "expo-sqlite";
import { Interface, Transaction } from "ethers";

import { computeRpcConfigFingerprint } from "../adapters/rpc/router";
import { readEvmChainRegistry } from "../adapters/sqlite/chains";
import { listContacts } from "../adapters/sqlite/contacts";
import { readAccountRegistry } from "../adapters/sqlite/accountRegistry";
import type { SecretAccount } from "../domain/account";
import { formatBaseUnits } from "../domain/balance";
import type { EvmChainConfig } from "../domain/chain";
import {
  revalidateEip1559FeeEditPreparation,
  type Eip1559FeeEditPreparation,
} from "../domain/eip1559FeeEdit";
import { parseNativeSendAmount } from "../domain/send";
import {
  createNativeTransferPreflight,
  deriveEip1559FeeInput,
  parseCanonicalEthereumQuantity,
  prepareNativeTransferPreflight,
  type NativeTransferPreflight,
} from "../domain/nativeTransferPreflight";
import type { RpcPort, RpcReadSession } from "../ports/rpc";
import { OP_STACK_GAS_PRICE_ORACLE } from "../domain/opStackFee";
import {
  revalidateSendRecipient,
  type ResolvedSendRecipient,
} from "./sendRecipient";

const REQUEST_KEYS = new Set([
  "signerId",
  "recipient",
  "amountDecimal",
  "expectedChainId",
]);
const MAX_REQUEST_SIGNER_ID_LENGTH = 256;
const PREFLIGHT_LIFETIME_MS = 60_000;
const SIMPLE_SELF_TRANSFER_GAS = "0x5208";
const HASH = /^0x[0-9a-f]{64}$/;
const PREFLIGHT_RPC_METHODS = Object.freeze([
  "eth_getBlockByNumber",
  "eth_getBalance",
  "eth_getTransactionCount",
  "eth_getCode",
  "eth_feeHistory",
  "eth_estimateGas",
  "eth_simulateV1",
  "eth_chainId",
]);
const BASE_PREFLIGHT_RPC_METHODS = Object.freeze([
  ...PREFLIGHT_RPC_METHODS,
  "eth_call",
]);
const BASE_L1_FEE_RESULT = /^0x[0-9a-f]{64}$/;
const BASE_L1_FEE_ORACLE_INTERFACE = new Interface([
  "function getL1Fee(bytes transaction) view returns (uint256)",
]);
const MAX_NATIVE_TRANSFER_GAS_LIMIT = 12_500_000n;

export interface NativeTransferPreflightRequest {
  readonly signerId: string;
  /** Constrains persisted authority to the network shown by the composer. */
  readonly expectedChainId?: string;
  /** A contact's exact revision, or a canonical manually-entered address. */
  readonly recipient: ResolvedSendRecipient;
  readonly amountDecimal: string;
}

export type NativeTransferPreflightAuthorityErrorCode =
  | "invalid-request"
  | "network-changed"
  | "signer-unavailable"
  | "unsupported-fee-semantics";

export class NativeTransferPreflightAuthorityError extends Error {
  constructor(readonly code: NativeTransferPreflightAuthorityErrorCode) {
    super(`Native transfer preflight failed: ${code}`);
    this.name = "NativeTransferPreflightAuthorityError";
  }
}

interface AnchoredBlock {
  readonly number: string;
  readonly hash: string;
  readonly gasLimit: unknown;
  readonly baseFeePerGas: string;
}

interface SimulationProof {
  readonly blockNumber: string;
  readonly blockHash: string;
  readonly parentHash: string;
  readonly gasUsed: string;
  readonly callCount: 1;
  readonly succeeded: true;
}

function invalidRequest(): never {
  throw new NativeTransferPreflightAuthorityError("invalid-request");
}

function exactRequest(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    invalidRequest();
  }
  try {
    const prototype = Object.getPrototypeOf(input);
    const keys = Reflect.ownKeys(input);
    if (
      (prototype !== Object.prototype && prototype !== null) ||
      (keys.length !== 3 && keys.length !== REQUEST_KEYS.size) ||
      keys.some((key) => typeof key !== "string" || !REQUEST_KEYS.has(key))
    ) {
      invalidRequest();
    }
    const record: Record<string, unknown> = Object.create(null) as Record<
      string,
      unknown
    >;
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(input, key);
      if (!descriptor?.enumerable || !("value" in descriptor)) invalidRequest();
      record[key as string] = descriptor.value;
    }
    if (
      typeof record.signerId !== "string" ||
      record.signerId.length === 0 ||
      record.signerId.length > MAX_REQUEST_SIGNER_ID_LENGTH ||
      typeof record.amountDecimal !== "string" ||
      !("recipient" in record) ||
      ("expectedChainId" in record &&
        (typeof record.expectedChainId !== "string" ||
          !/^eip155:[1-9][0-9]*$/u.test(record.expectedChainId)))
    ) {
      invalidRequest();
    }
    return record;
  } catch (error) {
    if (error instanceof NativeTransferPreflightAuthorityError) throw error;
    invalidRequest();
  }
}

function ownDataRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Invalid RPC result");
  }
  try {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new Error("Invalid RPC result");
    }
    const record: Record<string, unknown> = Object.create(null) as Record<
      string,
      unknown
    >;
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key !== "string") throw new Error("Invalid RPC result");
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor?.enumerable || !("value" in descriptor)) {
        throw new Error("Invalid RPC result");
      }
      record[key] = descriptor.value;
    }
    return record;
  } catch {
    throw new Error("Invalid RPC result");
  }
}

function canonicalQuantity(value: unknown): string {
  const parsed = parseCanonicalEthereumQuantity(value);
  return `0x${parsed.toString(16)}`;
}

function readAnchoredBlock(value: unknown): AnchoredBlock {
  const record = ownDataRecord(value);
  const number = canonicalQuantity(record.number);
  const baseFeePerGas = canonicalQuantity(record.baseFeePerGas);
  if (typeof record.hash !== "string" || !HASH.test(record.hash)) {
    throw new Error("Invalid block hash");
  }
  return Object.freeze({
    number,
    hash: record.hash,
    gasLimit: record.gasLimit,
    baseFeePerGas,
  });
}

async function requireCanonicalAnchor(
  session: RpcReadSession,
  anchor: AnchoredBlock,
): Promise<void> {
  const current = readAnchoredBlock(
    await read(session, "eth_getBlockByNumber", [anchor.number, false]),
  );
  if (current.number !== anchor.number || current.hash !== anchor.hash) {
    throw new Error("Preflight block changed");
  }
}

function readSimulationProof(value: unknown): SimulationProof {
  if (!Array.isArray(value) || value.length !== 1) {
    throw new Error("Invalid simulation result");
  }
  const block = ownDataRecord(value[0]);
  const blockNumber = canonicalQuantity(block.number);
  if (typeof block.hash !== "string" || !HASH.test(block.hash)) {
    throw new Error("Invalid simulation block");
  }
  if (typeof block.parentHash !== "string" || !HASH.test(block.parentHash)) {
    throw new Error("Invalid simulation parent block");
  }
  if (!Array.isArray(block.calls) || block.calls.length !== 1) {
    throw new Error("Invalid simulation calls");
  }
  const call = ownDataRecord(block.calls[0]);
  const gasUsed = canonicalQuantity(call.gasUsed);
  if (
    call.status !== "0x1" ||
    parseCanonicalEthereumQuantity(gasUsed) === 0n ||
    typeof call.returnData !== "string" ||
    !/^0x(?:[0-9a-f]{2})*$/.test(call.returnData) ||
    !Array.isArray(call.logs)
  ) {
    throw new Error("Simulation reverted or malformed");
  }
  return Object.freeze({
    blockNumber,
    blockHash: block.hash,
    parentHash: block.parentHash,
    gasUsed,
    callCount: 1,
    succeeded: true,
  });
}

function sameSigner(left: SecretAccount, right: SecretAccount): boolean {
  return (
    left.id === right.id &&
    left.type === right.type &&
    left.address === right.address &&
    left.vaultId === right.vaultId &&
    left.derivationPath === right.derivationPath
  );
}

function sameChain(left: EvmChainConfig, right: EvmChainConfig): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

async function readSigner(
  database: SQLiteDatabase,
  signerId: string,
): Promise<SecretAccount> {
  const selected = (await readAccountRegistry(database)).selected;
  const signer = selected?.type === "watch" ? undefined : selected;
  if (!signer || signer.id !== signerId) {
    throw new NativeTransferPreflightAuthorityError("signer-unavailable");
  }
  return signer;
}

function configurationFingerprint(chain: EvmChainConfig): string {
  return computeRpcConfigFingerprint({
    chainId: chain.id,
    endpoints: chain.rpcEndpoints,
  });
}

function requestValue(amountBaseUnits: bigint): string {
  return `0x${amountBaseUnits.toString(16)}`;
}

function requiresUnsupportedFeeSemantics(chain: EvmChainConfig): boolean {
  return (
    chain.id !== "eip155:1" &&
    chain.id !== "eip155:11155111" &&
    chain.id !== "eip155:8453"
  );
}

function exactBaseUnsignedTransaction(input: {
  readonly chain: EvmChainConfig;
  readonly nonce: string;
  readonly recipient: string;
  readonly value: bigint;
  readonly gasEstimate: string;
  readonly blockGasLimit: unknown;
  readonly maxFeePerGas: string;
  readonly maxPriorityFeePerGas: string;
}): `0x02${string}` {
  try {
    const estimated = BigInt(input.gasEstimate);
    const blockLimit = parseCanonicalEthereumQuantity(input.blockGasLimit);
    const cap =
      blockLimit < MAX_NATIVE_TRANSFER_GAS_LIMIT
        ? blockLimit
        : MAX_NATIVE_TRANSFER_GAS_LIMIT;
    const padded = (estimated * 3n + 1n) / 2n;
    const gasLimit = padded > cap ? cap : padded;
    const serialized = Transaction.from({
      type: 2,
      chainId: BigInt(input.chain.id.slice("eip155:".length)),
      nonce: Number(BigInt(input.nonce)),
      to: input.recipient,
      value: input.value,
      gasLimit,
      maxFeePerGas: BigInt(input.maxFeePerGas),
      maxPriorityFeePerGas: BigInt(input.maxPriorityFeePerGas),
      data: "0x",
      accessList: [],
    }).unsignedSerialized;
    if (!/^0x02[0-9a-f]+$/.test(serialized)) throw new Error("unsigned");
    return serialized as `0x02${string}`;
  } catch {
    throw new NativeTransferPreflightAuthorityError(
      "unsupported-fee-semantics",
    );
  }
}

async function baseAdditionalFee(
  session: RpcReadSession,
  chain: EvmChainConfig,
  anchor: AnchoredBlock,
  unsignedTransaction: `0x02${string}`,
): Promise<
  Readonly<{
    kind: "op-stack-l1-fee";
    l1Fee: `0x${string}`;
    oracle: typeof OP_STACK_GAS_PRICE_ORACLE;
    unsignedTransaction: `0x02${string}`;
  }>
> {
  const data = BASE_L1_FEE_ORACLE_INTERFACE.encodeFunctionData("getL1Fee", [
    unsignedTransaction,
  ]);
  const result = await read(session, "eth_call", [
    Object.freeze({ to: OP_STACK_GAS_PRICE_ORACLE, data }),
    Object.freeze({ blockHash: anchor.hash, requireCanonical: true }),
  ]);
  if (
    chain.id !== "eip155:8453" ||
    typeof result !== "string" ||
    !BASE_L1_FEE_RESULT.test(result)
  ) {
    throw new NativeTransferPreflightAuthorityError(
      "unsupported-fee-semantics",
    );
  }
  await requireCanonicalAnchor(session, anchor);
  return Object.freeze({
    kind: "op-stack-l1-fee" as const,
    l1Fee: `0x${BigInt(result).toString(16)}` as `0x${string}`,
    oracle: OP_STACK_GAS_PRICE_ORACLE,
    unsignedTransaction,
  });
}

async function rereadAuthority(
  database: SQLiteDatabase,
  rpc: RpcPort,
  signerId: string,
  initialSigner: SecretAccount,
  initialChain: EvmChainConfig,
  initialRecipient: ResolvedSendRecipient,
): Promise<
  Readonly<{
    signer: SecretAccount;
    chain: EvmChainConfig;
    recipient: ResolvedSendRecipient;
  }>
> {
  const signer = await readSigner(database, signerId);
  const chain = (await readEvmChainRegistry(database)).selected;
  const recipient = revalidateSendRecipient(
    initialRecipient,
    await listContacts(database),
  );
  if (!sameSigner(initialSigner, signer)) {
    throw new NativeTransferPreflightAuthorityError("signer-unavailable");
  }
  if (
    !sameChain(initialChain, chain) ||
    rpc.getChainId() !== chain.id ||
    rpc.getConfigFingerprint() !== configurationFingerprint(chain)
  ) {
    throw new NativeTransferPreflightAuthorityError("network-changed");
  }
  if (requiresUnsupportedFeeSemantics(chain)) {
    throw new NativeTransferPreflightAuthorityError(
      "unsupported-fee-semantics",
    );
  }
  return Object.freeze({ signer, chain, recipient });
}

async function read(
  session: RpcReadSession,
  method:
    | "eth_getBlockByNumber"
    | "eth_getBalance"
    | "eth_getTransactionCount"
    | "eth_getCode"
    | "eth_feeHistory"
    | "eth_estimateGas"
    | "eth_simulateV1"
    | "eth_chainId"
    | "eth_call",
  params: readonly unknown[],
): Promise<unknown> {
  return session.request(method, params);
}

/**
 * Builds one nonconfirmable native-transfer evidence review from fresh
 * authority and one endpoint-pinned RPC session. The caller's request carries
 * only a signer identity, contact revision/address, and amount—not a display
 * draft—so no stale display data can become confirmation authority.
 */
async function buildNativeTransferPreflightForFeePolicy(
  database: SQLiteDatabase,
  rpc: RpcPort,
  input: NativeTransferPreflightRequest,
  nowMs: () => number = Date.now,
  feeEditCandidate?: unknown,
): Promise<NativeTransferPreflight> {
  const request = exactRequest(input);
  let feeEdit: Eip1559FeeEditPreparation | undefined;
  if (feeEditCandidate !== undefined) {
    try {
      feeEdit = revalidateEip1559FeeEditPreparation(feeEditCandidate);
      if (nowMs() >= feeEdit.expiresAtMs) throw new Error("expired");
    } catch {
      throw new NativeTransferPreflightAuthorityError("invalid-request");
    }
  }
  const signerId = request.signerId as string;
  const initialSigner = await readSigner(database, signerId);
  const initialChain = (await readEvmChainRegistry(database)).selected;
  if (
    (request.expectedChainId !== undefined &&
      request.expectedChainId !== initialChain.id) ||
    rpc.getChainId() !== initialChain.id ||
    rpc.getConfigFingerprint() !== configurationFingerprint(initialChain)
  ) {
    throw new NativeTransferPreflightAuthorityError("network-changed");
  }
  if (requiresUnsupportedFeeSemantics(initialChain)) {
    throw new NativeTransferPreflightAuthorityError(
      "unsupported-fee-semantics",
    );
  }
  const initialRecipient = revalidateSendRecipient(
    request.recipient,
    await listContacts(database),
  );
  const amountBaseUnits = parseNativeSendAmount(
    request.amountDecimal,
    initialChain.nativeCurrency.decimals,
  );
  const amount = Object.freeze({
    decimal: formatBaseUnits(
      amountBaseUnits,
      initialChain.nativeCurrency.decimals,
    ),
    baseUnits: amountBaseUnits,
  });

  let session: RpcReadSession | undefined;
  try {
    session = await rpc.openReadSession(
      initialChain.id === "eip155:8453"
        ? BASE_PREFLIGHT_RPC_METHODS
        : PREFLIGHT_RPC_METHODS,
    );
    const anchoredBlock = readAnchoredBlock(
      await read(session, "eth_getBlockByNumber", ["latest", false]),
    );
    const anchoredBalance = await read(session, "eth_getBalance", [
      initialSigner.address,
      anchoredBlock.hash,
    ]);
    const anchoredNonce = await read(session, "eth_getTransactionCount", [
      initialSigner.address,
      anchoredBlock.hash,
    ]);
    const senderCode = await read(session, "eth_getCode", [
      initialSigner.address,
      anchoredBlock.hash,
    ]);
    const recipientCode = await read(session, "eth_getCode", [
      initialRecipient.address,
      anchoredBlock.hash,
    ]);
    const pendingBalance = await read(session, "eth_getBalance", [
      initialSigner.address,
      "pending",
    ]);
    const pendingNonce = await read(session, "eth_getTransactionCount", [
      initialSigner.address,
      "pending",
    ]);
    await requireCanonicalAnchor(session, anchoredBlock);
    // RpcPort deliberately redacts remote RPC error details. Until a typed
    // method-not-found signal exists, every feeHistory error fails closed;
    // do not guess that legacy gasPrice is safe to use.
    const fee = deriveEip1559FeeInput(
      await read(session, "eth_feeHistory", [
        "0x14",
        anchoredBlock.number,
        [10, 60],
      ]),
      anchoredBlock.number,
      anchoredBlock.baseFeePerGas,
    );
    const executionFee = feeEdit
      ? {
          ...fee,
          maxFeePerGas: `0x${feeEdit.fees.maxFeePerGas.toString(16)}`,
          maxPriorityFeePerGas: `0x${feeEdit.fees.maxPriorityFeePerGas.toString(16)}`,
        }
      : fee;
    const transaction = Object.freeze({
      from: initialSigner.address,
      to: initialRecipient.address,
      value: requestValue(amountBaseUnits),
      nonce: canonicalQuantity(anchoredNonce),
      input: "0x",
      type: "0x2",
      maxFeePerGas: executionFee.maxFeePerGas,
      maxPriorityFeePerGas: executionFee.maxPriorityFeePerGas,
      accessList: [],
    });
    // A no-code EOA sending an empty-input transaction to itself consumes the
    // protocol intrinsic gas exactly. Avoid asking the RPC to estimate this
    // one shape: common endpoints reject an unfunded zero-value self-transfer
    // before we can classify the missing network fee for the user.
    const gasEstimate =
      initialSigner.address === initialRecipient.address &&
      senderCode === "0x" &&
      recipientCode === "0x"
        ? SIMPLE_SELF_TRANSFER_GAS
        : await read(session, "eth_estimateGas", [
            transaction,
            anchoredBlock.number,
          ]);
    await requireCanonicalAnchor(session, anchoredBlock);
    const preparationAuthority = await rereadAuthority(
      database,
      rpc,
      signerId,
      initialSigner,
      initialChain,
      initialRecipient,
    );
    const observedAtMs = nowMs();
    const expiresAtMs = Math.min(
      observedAtMs + PREFLIGHT_LIFETIME_MS,
      feeEdit?.expiresAtMs ?? Number.MAX_SAFE_INTEGER,
    );
    if (expiresAtMs <= observedAtMs) {
      throw new NativeTransferPreflightAuthorityError("invalid-request");
    }
    const additionalFee =
      preparationAuthority.chain.id === "eip155:8453"
        ? await baseAdditionalFee(
            session,
            preparationAuthority.chain,
            anchoredBlock,
            exactBaseUnsignedTransaction({
              chain: preparationAuthority.chain,
              nonce: canonicalQuantity(pendingNonce),
              recipient: preparationAuthority.recipient.address,
              value: amountBaseUnits,
              gasEstimate: canonicalQuantity(gasEstimate),
              blockGasLimit: anchoredBlock.gasLimit,
              maxFeePerGas: executionFee.maxFeePerGas,
              maxPriorityFeePerGas: executionFee.maxPriorityFeePerGas,
            }),
          )
        : undefined;
    const prepared = prepareNativeTransferPreflight({
      signer: {
        id: preparationAuthority.signer.id,
        type: preparationAuthority.signer.type,
        address: preparationAuthority.signer.address,
        vaultId: preparationAuthority.signer.vaultId,
        derivationPath: preparationAuthority.signer.derivationPath,
      },
      chain: {
        id: preparationAuthority.chain.id,
        name: preparationAuthority.chain.name,
        testnet: preparationAuthority.chain.testnet,
        currency: {
          symbol: preparationAuthority.chain.nativeCurrency.symbol,
          decimals: preparationAuthority.chain.nativeCurrency.decimals,
        },
      },
      recipient: {
        address: preparationAuthority.recipient.address,
        ...(preparationAuthority.recipient.kind === "contact"
          ? { contact: preparationAuthority.recipient }
          : {}),
      },
      amount,
      configFingerprint: configurationFingerprint(preparationAuthority.chain),
      additionalFeeSemantics: additionalFee?.kind ?? "none",
      ...(additionalFee ? { additionalFee } : {}),
      anchoredBlock: {
        number: anchoredBlock.number,
        hash: anchoredBlock.hash,
        gasLimit: anchoredBlock.gasLimit,
      },
      balances: { anchored: anchoredBalance, pending: pendingBalance },
      nonces: { anchored: anchoredNonce, pending: pendingNonce },
      code: { sender: senderCode, recipient: recipientCode },
      gasEstimate,
      fee: executionFee,
      ...(feeEdit ? { feePolicy: "user-override" as const, feeEdit } : {}),
      observedAtMs,
      expiresAtMs,
    });
    if (prepared.unsignedTransaction.type !== "eip1559") {
      throw new Error("Legacy fee policy is unavailable in this preflight");
    }
    if (prepared.simulationCall.type !== "0x2") {
      throw new Error("Legacy simulation is unavailable in this preflight");
    }
    const simulation = readSimulationProof(
      await read(session, "eth_simulateV1", [
        {
          blockStateCalls: [
            {
              calls: [prepared.simulationCall],
            },
          ],
          validation: true,
        },
        anchoredBlock.hash,
      ]),
    );
    await requireCanonicalAnchor(session, anchoredBlock);
    const finalChainId = canonicalQuantity(
      await read(session, "eth_chainId", []),
    );
    if (
      BigInt(finalChainId) !== BigInt(initialChain.id.slice("eip155:".length))
    ) {
      throw new NativeTransferPreflightAuthorityError("network-changed");
    }

    await rereadAuthority(
      database,
      rpc,
      signerId,
      initialSigner,
      initialChain,
      initialRecipient,
    );
    if (feeEdit && nowMs() >= feeEdit.expiresAtMs) {
      throw new NativeTransferPreflightAuthorityError("invalid-request");
    }
    return createNativeTransferPreflight({
      prepared,
      simulation,
      evaluatedAtMs: nowMs(),
    });
  } finally {
    session?.close();
  }
}

/** Fresh automatic-fee native-transfer evidence. */
export function buildNativeTransferPreflight(
  database: SQLiteDatabase,
  rpc: RpcPort,
  input: NativeTransferPreflightRequest,
  nowMs: () => number = Date.now,
): Promise<NativeTransferPreflight> {
  return buildNativeTransferPreflightForFeePolicy(database, rpc, input, nowMs);
}

/** Fresh native-transfer evidence for one immutable user-reviewed fee pair. */
export function buildNativeTransferFeeEditPreflight(
  database: SQLiteDatabase,
  rpc: RpcPort,
  input: NativeTransferPreflightRequest,
  feeEditCandidate: unknown,
  nowMs: () => number = Date.now,
): Promise<NativeTransferPreflight> {
  return buildNativeTransferPreflightForFeePolicy(
    database,
    rpc,
    input,
    nowMs,
    feeEditCandidate,
  );
}
