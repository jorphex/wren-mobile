import {
  getCreateAddress,
  getAddress,
  keccak256,
  Transaction,
  verifyAuthorization,
  ZeroAddress,
} from "ethers";

import { canonicalizeEip155ChainId } from "./chain";
import {
  GENERIC_CONTRACT_CALL_PROFILE,
  MAX_CONTRACT_CALL_DATA_BYTES,
  maximumStoredTransactionBytes,
} from "./contractCallLimits";

const SOURCE_KEYS = Object.freeze([
  "operationId",
  "profile",
  "chainId",
  "signerAddress",
  "unsignedTransaction",
  "state",
  "rawTransaction",
  "hash",
  "createdAt",
  "updatedAt",
] as const);
const OPERATION_ID = /^txop:[0-9a-f]{32}$/;
const HASH = /^0x[0-9a-f]{64}$/;
const TYPE_2_TRANSACTION = /^0x02(?:[0-9a-f]{2})+$/;
const TYPE_4_TRANSACTION = /^0x04(?:[0-9a-f]{2})+$/;
const ERC20_TRANSFER_DATA =
  /^0xa9059cbb000000000000000000000000(?!0000000000000000000000000000000000000000)[0-9a-f]{40}[0-9a-f]{64}$/;
const MAX_GAS_LIMIT = 12_500_000n;
const MAX_FEE_PER_GAS = 9_999_000_000_000n;
const MAX_UINT256 = (1n << 256n) - 1n;
const HALF_ORDER =
  0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0n;

export type TransactionInspectorKind =
  | "native-transfer"
  | "contract-call"
  | "contract-deployment"
  | "earn-workflow-step"
  | "erc20-transfer"
  | "eip7702-revocation";

export type TransactionInspectorProfile =
  | "native-transfer-type2-v1"
  | "single-contract-call-type2-v1"
  | "earn-workflow-contract-call-type2-v1"
  | "erc20-transfer-type2-v1"
  | "eip7702-self-revocation-type4-v1";

/** The minimal, already reread SQLite operation surface accepted by the inspector. */
export interface TransactionInspectorSource {
  readonly operationId: `txop:${string}`;
  readonly profile: TransactionInspectorProfile;
  readonly chainId: `eip155:${string}`;
  readonly signerAddress: string;
  readonly unsignedTransaction: `0x02${string}` | `0x04${string}`;
  readonly state:
    | "reviewing"
    | "interrupted"
    | "signed"
    | "submitting"
    | "submission-uncertain"
    | "submitted";
  readonly rawTransaction: `0x02${string}` | `0x04${string}` | null;
  readonly hash: `0x${string}` | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface TransactionInspectorErc20Facts {
  readonly tokenContract: string;
  readonly recipient: string;
  readonly amountBaseUnits: bigint;
}

/**
 * A bounded local projection. Serialized transaction bytes and calldata never
 * leave this domain boundary.
 */
export interface TransactionInspectorLocalFacts {
  readonly kind: TransactionInspectorKind;
  readonly profile: TransactionInspectorProfile;
  readonly chainId: `eip155:${string}`;
  readonly from: string;
  readonly to: string;
  readonly nativeValueBaseUnits: bigint;
  readonly nonce: bigint;
  readonly gasLimit: bigint;
  readonly maxFeePerGas: bigint;
  readonly maxPriorityFeePerGas: bigint;
  readonly maxFeeReserveBaseUnits: bigint;
  readonly transactionHash: `0x${string}` | null;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly calldataByteCount: number;
  readonly calldataSelector: `0x${string}` | null;
  readonly erc20: TransactionInspectorErc20Facts | null;
}

export class TransactionInspectorError extends Error {
  constructor(readonly code: "invalid-operation") {
    super(code);
    this.name = "TransactionInspectorError";
  }
}

type ExactRecord = Record<string, unknown>;

function fail(): never {
  throw new TransactionInspectorError("invalid-operation");
}

function exactRecord(candidate: unknown): ExactRecord {
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
    fail();
  }
  try {
    const ownKeys = Reflect.ownKeys(candidate);
    const prototype = Object.getPrototypeOf(candidate);
    if (
      (prototype !== Object.prototype && prototype !== null) ||
      ownKeys.length !== SOURCE_KEYS.length ||
      ownKeys.some(
        (key) =>
          typeof key !== "string" ||
          !SOURCE_KEYS.includes(key as (typeof SOURCE_KEYS)[number]),
      )
    ) {
      fail();
    }
    const snapshot = Object.create(null) as ExactRecord;
    for (const key of SOURCE_KEYS) {
      const descriptor = Object.getOwnPropertyDescriptor(candidate, key);
      if (!descriptor?.enumerable || !("value" in descriptor)) fail();
      snapshot[key] = descriptor.value;
    }
    return snapshot;
  } catch (error) {
    if (error instanceof TransactionInspectorError) throw error;
    fail();
  }
}

function canonicalAddress(value: unknown): string {
  if (typeof value !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(value)) fail();
  try {
    const address = getAddress(value);
    if (address !== value || address === ZeroAddress) fail();
    return address;
  } catch (error) {
    if (error instanceof TransactionInspectorError) throw error;
    fail();
  }
}

function canonicalTime(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) <= 0) fail();
  return value as number;
}

function kindFor(
  profile: TransactionInspectorProfile,
): TransactionInspectorKind {
  return profile === "native-transfer-type2-v1"
    ? "native-transfer"
    : profile === "erc20-transfer-type2-v1"
      ? "erc20-transfer"
      : profile === "eip7702-self-revocation-type4-v1"
        ? "eip7702-revocation"
        : profile === "earn-workflow-contract-call-type2-v1"
          ? "earn-workflow-step"
          : "contract-call";
}

function sourceSnapshot(candidate: unknown): TransactionInspectorSource {
  const source = exactRecord(candidate);
  if (
    typeof source.operationId !== "string" ||
    !OPERATION_ID.test(source.operationId) ||
    (source.profile !== "native-transfer-type2-v1" &&
      source.profile !== "single-contract-call-type2-v1" &&
      source.profile !== "earn-workflow-contract-call-type2-v1" &&
      source.profile !== "erc20-transfer-type2-v1" &&
      source.profile !== "eip7702-self-revocation-type4-v1") ||
    typeof source.unsignedTransaction !== "string" ||
    !(
      source.profile === "eip7702-self-revocation-type4-v1"
        ? TYPE_4_TRANSACTION
        : TYPE_2_TRANSACTION
    ).test(source.unsignedTransaction) ||
    source.unsignedTransaction.length >
      maximumStoredTransactionBytes(source.profile) * 2 + 2 ||
    source.unsignedTransaction.length < 6 ||
    source.unsignedTransaction.length % 2 !== 0 ||
    (source.state !== "reviewing" &&
      source.state !== "interrupted" &&
      source.state !== "signed" &&
      source.state !== "submitting" &&
      source.state !== "submission-uncertain" &&
      source.state !== "submitted")
  ) {
    fail();
  }
  let chainId: `eip155:${string}`;
  try {
    chainId = canonicalizeEip155ChainId(source.chainId);
  } catch {
    fail();
  }
  if (chainId !== source.chainId) fail();
  const signerAddress = canonicalAddress(source.signerAddress);
  const createdAt = canonicalTime(source.createdAt);
  const updatedAt = canonicalTime(source.updatedAt);
  if (updatedAt < createdAt) fail();
  const unsigned =
    source.state === "reviewing" || source.state === "interrupted";
  if (
    unsigned !== (source.rawTransaction === null && source.hash === null) ||
    (!unsigned &&
      (typeof source.rawTransaction !== "string" ||
        !(
          source.profile === "eip7702-self-revocation-type4-v1"
            ? TYPE_4_TRANSACTION
            : TYPE_2_TRANSACTION
        ).test(source.rawTransaction) ||
        source.rawTransaction.length >
          maximumStoredTransactionBytes(source.profile) * 2 + 2 ||
        source.rawTransaction.length < 6 ||
        source.rawTransaction.length % 2 !== 0 ||
        typeof source.hash !== "string" ||
        !HASH.test(source.hash)))
  ) {
    fail();
  }
  return Object.freeze({
    operationId: source.operationId as `txop:${string}`,
    profile: source.profile as TransactionInspectorProfile,
    chainId,
    signerAddress,
    unsignedTransaction: source.unsignedTransaction as
      `0x02${string}` | `0x04${string}`,
    state: source.state as TransactionInspectorSource["state"],
    rawTransaction: source.rawTransaction as
      `0x02${string}` | `0x04${string}` | null,
    hash: source.hash as `0x${string}` | null,
    createdAt,
    updatedAt,
  });
}

function signedRevocationMatchesTemplate(
  transaction: Transaction,
  template: Transaction,
  signerAddress: string,
): boolean {
  const authorization = transaction.authorizationList?.[0];
  const expected = template.authorizationList?.[0];
  if (!authorization || !expected) return false;
  let authority: string;
  try {
    authority = verifyAuthorization(
      {
        address: authorization.address,
        chainId: authorization.chainId,
        nonce: authorization.nonce,
      },
      authorization.signature,
    );
  } catch {
    return false;
  }
  return (
    transaction.chainId === template.chainId &&
    transaction.nonce === template.nonce &&
    transaction.to === template.to &&
    transaction.value === template.value &&
    transaction.data === template.data &&
    transaction.gasLimit === template.gasLimit &&
    transaction.maxFeePerGas === template.maxFeePerGas &&
    transaction.maxPriorityFeePerGas === template.maxPriorityFeePerGas &&
    transaction.accessList?.length === 0 &&
    transaction.authorizationList?.length === 1 &&
    authorization.address === ZeroAddress &&
    authorization.chainId === expected.chainId &&
    authorization.nonce === expected.nonce &&
    BigInt(authorization.signature.r) !== 0n &&
    BigInt(authorization.signature._s) !== 0n &&
    BigInt(authorization.signature._s) <= HALF_ORDER &&
    authority === signerAddress
  );
}

function validateTransaction(source: TransactionInspectorSource): {
  readonly transaction: Transaction;
  readonly hash: `0x${string}` | null;
} {
  const serialized = source.rawTransaction ?? source.unsignedTransaction;
  let transaction: Transaction;
  try {
    transaction = Transaction.from(serialized);
  } catch {
    fail();
  }
  const signed = source.rawTransaction !== null;
  let signatureValid = false;
  try {
    const signature = transaction.signature;
    signatureValid =
      signed &&
      signature !== null &&
      transaction.isValid() &&
      BigInt(signature.r) !== 0n &&
      BigInt(signature._s) !== 0n &&
      BigInt(signature._s) <= HALF_ORDER;
  } catch {
    fail();
  }
  if (
    transaction.type !==
      (source.profile === "eip7702-self-revocation-type4-v1" ? 4 : 2) ||
    (transaction.to === null &&
      (source.profile !== GENERIC_CONTRACT_CALL_PROFILE ||
        transaction.data === "0x")) ||
    transaction.to === ZeroAddress ||
    transaction.chainId.toString() !== source.chainId.slice(7) ||
    !Number.isSafeInteger(transaction.nonce) ||
    transaction.nonce < 0 ||
    transaction.gasLimit < 1n ||
    transaction.gasLimit > MAX_GAS_LIMIT ||
    transaction.maxFeePerGas === null ||
    transaction.maxPriorityFeePerGas === null ||
    transaction.maxPriorityFeePerGas < 0n ||
    transaction.maxFeePerGas < transaction.maxPriorityFeePerGas ||
    transaction.maxFeePerGas > MAX_FEE_PER_GAS ||
    transaction.accessList === null ||
    transaction.accessList.length !== 0 ||
    (!signed &&
      (transaction.signature !== null ||
        transaction.unsignedSerialized !== source.unsignedTransaction)) ||
    (signed &&
      (!signatureValid ||
        transaction.serialized !== source.rawTransaction ||
        (source.profile === "eip7702-self-revocation-type4-v1"
          ? !signedRevocationMatchesTemplate(
              transaction,
              Transaction.from(source.unsignedTransaction),
              source.signerAddress,
            )
          : transaction.unsignedSerialized !== source.unsignedTransaction) ||
        transaction.from !== source.signerAddress ||
        transaction.hash !== source.hash ||
        keccak256(source.rawTransaction as string) !== source.hash))
  ) {
    fail();
  }
  return Object.freeze({
    transaction,
    hash: signed ? (source.hash as `0x${string}`) : null,
  });
}

/**
 * Reconstructs bounded detail only from a canonical stored profile transaction.
 * Reviewing rows deliberately have no detail surface; interrupted rows use only
 * their validated unsigned transaction and therefore cannot invent a hash.
 */
export function inspectTransactionOperation(
  candidate: unknown,
): TransactionInspectorLocalFacts {
  const source = sourceSnapshot(candidate);
  if (source.state === "reviewing") fail();
  const { transaction, hash } = validateTransaction(source);
  const maxFeePerGas = transaction.maxFeePerGas;
  const maxPriorityFeePerGas = transaction.maxPriorityFeePerGas;
  if (maxFeePerGas === null || maxPriorityFeePerGas === null) fail();
  const data = transaction.data;
  const calldataByteCount = (data.length - 2) / 2;
  const profileValid =
    (source.profile === "native-transfer-type2-v1" && data === "0x") ||
    (source.profile === GENERIC_CONTRACT_CALL_PROFILE &&
      calldataByteCount <= MAX_CONTRACT_CALL_DATA_BYTES) ||
    (source.profile === "earn-workflow-contract-call-type2-v1" &&
      calldataByteCount <= 768) ||
    (source.profile === "erc20-transfer-type2-v1" &&
      transaction.value === 0n &&
      ERC20_TRANSFER_DATA.test(data)) ||
    (source.profile === "eip7702-self-revocation-type4-v1" &&
      transaction.value === 0n &&
      data === "0x" &&
      transaction.to === source.signerAddress);
  const maxFeeReserveBaseUnits = transaction.gasLimit * maxFeePerGas;
  if (!profileValid || maxFeeReserveBaseUnits > MAX_UINT256) fail();

  const erc20 =
    source.profile === "erc20-transfer-type2-v1"
      ? Object.freeze({
          tokenContract: transaction.to as string,
          recipient: getAddress(`0x${data.slice(34, 74)}`),
          amountBaseUnits: BigInt(`0x${data.slice(74)}`),
        })
      : null;
  return Object.freeze({
    kind:
      transaction.to === null ? "contract-deployment" : kindFor(source.profile),
    profile: source.profile,
    chainId: source.chainId,
    from: signedFrom(source, transaction),
    to:
      transaction.to ??
      getCreateAddress({
        from: source.signerAddress,
        nonce: transaction.nonce,
      }),
    nativeValueBaseUnits: transaction.value,
    nonce: BigInt(transaction.nonce),
    gasLimit: transaction.gasLimit,
    maxFeePerGas,
    maxPriorityFeePerGas,
    maxFeeReserveBaseUnits,
    transactionHash: hash,
    createdAt: source.createdAt,
    updatedAt: source.updatedAt,
    calldataByteCount,
    calldataSelector:
      transaction.to === null || calldataByteCount < 4
        ? null
        : (data.slice(0, 10) as `0x${string}`),
    erc20,
  });
}

function signedFrom(
  source: TransactionInspectorSource,
  transaction: Transaction,
): string {
  return source.rawTransaction === null
    ? source.signerAddress
    : (transaction.from as string);
}
