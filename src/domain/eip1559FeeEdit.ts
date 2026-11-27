import { getAddress, keccak256, toUtf8Bytes, Transaction } from "ethers";

import { canonicalizeEip155ChainId, type Eip155ChainId } from "./chain";
import {
  GENERIC_CONTRACT_CALL_PROFILE,
  MAX_CONTRACT_CALL_DATA_BYTES,
  MAX_CONTRACT_CALL_TRANSACTION_BYTES,
  maximumStoredTransactionBytes,
} from "./contractCallLimits";
import {
  chainSigningProfile,
  matchesSigningFeeModel,
  type ChainSigningOperation,
} from "./chainSigningProfiles";

/** The only ordinary type-2 profiles whose existing review rails may consume an edit. */
export const EIP1559_FEE_EDIT_SOURCE_PROFILES = Object.freeze([
  "native-transfer-type2-v1",
  "single-contract-call-type2-v1",
  "erc20-transfer-type2-v1",
] as const);
export const EIP1559_FEE_EDIT_PROFILE =
  "eip1559-user-fee-edit-preparation-v1" as const;
export const MAX_EIP1559_FEE_EDIT_TTL_MS = 60_000;
export const MAX_EIP1559_FEE_EDIT_GAS_LIMIT = 12_500_000n;
export const MAX_EIP1559_FEE_EDIT_FEE_PER_GAS = 9_999_000_000_000n;
export const MAX_EIP1559_FEE_EDIT_DATA_BYTES = MAX_CONTRACT_CALL_DATA_BYTES;
export const MAX_EIP1559_FEE_EDIT_UNSIGNED_BYTES =
  MAX_CONTRACT_CALL_TRANSACTION_BYTES;

const MAX_UINT256 = (1n << 256n) - 1n;
const MAX_DATE_MS = 8_640_000_000_000_000;
const OPERATION_ID = /^txop:[0-9a-f]{32}$/u;
const FINGERPRINT = /^0x[0-9a-f]{64}$/u;
const SIGNER_ID = /^local:([0-9a-f]{32}):(0x[0-9a-f]{40})$/u;
const TYPE_2_TRANSACTION = /^0x02(?:[0-9a-f]{2})+$/u;
const ERC20_TRANSFER_DATA =
  /^0xa9059cbb000000000000000000000000(?!0000000000000000000000000000000000000000)[0-9a-f]{40}[0-9a-f]{64}$/u;
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

export type Eip1559FeeEditSourceProfile =
  (typeof EIP1559_FEE_EDIT_SOURCE_PROFILES)[number];

const sourceOperations: Record<
  Eip1559FeeEditSourceProfile,
  ChainSigningOperation
> = {
  "native-transfer-type2-v1": "native-transfer",
  "single-contract-call-type2-v1": "contract-call",
  "erc20-transfer-type2-v1": "erc20-transfer",
};

export type Eip1559FeeEditFailureCode =
  | "invalid-shape"
  | "invalid-source"
  | "source-not-reviewing"
  | "unsupported-profile"
  | "invalid-fees"
  | "fees-unchanged"
  | "invalid-expiry"
  | "invariant-violation"
  | "invalid-preparation";

export class Eip1559FeeEditError extends Error {
  constructor(readonly code: Eip1559FeeEditFailureCode) {
    super(code);
    this.name = "Eip1559FeeEditError";
  }
}

/**
 * Exact immutable outbox evidence selected for editing. The caller must obtain
 * it from a freshly revalidated transaction-operation row; this value grants
 * no signing, submission, or broadcast authority.
 */
export interface Eip1559FeeEditSource {
  readonly operationId: `txop:${string}`;
  readonly profile: Eip1559FeeEditSourceProfile;
  readonly chainId: Eip155ChainId;
  readonly configFingerprint: `0x${string}`;
  readonly preflightFingerprint: `0x${string}`;
  readonly signerId: `local:${string}:${string}`;
  readonly signerAddress: string;
  readonly unsignedTransaction: `0x02${string}`;
  readonly state: "reviewing";
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface Eip1559FeeEditInput {
  readonly source: Eip1559FeeEditSource;
  readonly fees: Readonly<{
    readonly maxFeePerGas: bigint;
    readonly maxPriorityFeePerGas: bigint;
  }>;
  readonly observedAtMs: number;
  readonly expiresAtMs: number;
}

export interface Eip1559FeeEditTransaction {
  readonly type: "eip1559";
  readonly chainId: Eip155ChainId;
  readonly nonce: bigint;
  readonly to: string | null;
  readonly value: bigint;
  readonly data: `0x${string}`;
  readonly gasLimit: bigint;
  readonly maxFeePerGas: bigint;
  readonly maxPriorityFeePerGas: bigint;
  readonly accessList: readonly [];
  readonly unsignedSerialized: `0x02${string}`;
  readonly fingerprint: `0x${string}`;
}

/**
 * A short-lived fee-selection preparation only. Profile-specific preflight
 * must consume it, gather fresh RPC evidence, and create a new review/outbox
 * row. It is deliberately nonconfirmable, nonsignable, and nonbroadcastable.
 */
export interface Eip1559FeeEditPreparation {
  readonly kind: "eip1559-fee-edit-preparation";
  readonly phase: "user-fees-prepared";
  readonly schemaVersion: 1;
  readonly profile: typeof EIP1559_FEE_EDIT_PROFILE;
  readonly confirmable: false;
  readonly signable: false;
  readonly broadcastable: false;
  readonly source: Readonly<Eip1559FeeEditSource>;
  readonly sourceFingerprint: `0x${string}`;
  readonly original: Eip1559FeeEditTransaction;
  readonly edited: Eip1559FeeEditTransaction;
  readonly fees: Readonly<{
    readonly policy: "user-override";
    /** Desktop V3 semantics: max base is the residual after priority. */
    readonly maxBaseFeePerGas: bigint;
    readonly maxPriorityFeePerGas: bigint;
    readonly maxFeePerGas: bigint;
  }>;
  readonly observedAtMs: number;
  readonly expiresAtMs: number;
  readonly fingerprint: `0x${string}`;
}

type ExactRecord = Record<string, unknown>;

function fail(code: Eip1559FeeEditFailureCode): never {
  throw new Eip1559FeeEditError(code);
}

function exactRecord(
  candidate: unknown,
  keys: readonly string[],
  code: Eip1559FeeEditFailureCode,
): ExactRecord {
  try {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate))
      fail(code);
    const prototype = Object.getPrototypeOf(candidate);
    const ownKeys = Reflect.ownKeys(candidate);
    if (
      (prototype !== Object.prototype && prototype !== null) ||
      ownKeys.length !== keys.length ||
      ownKeys.some((key) => typeof key !== "string" || !keys.includes(key))
    )
      fail(code);
    const result = Object.create(null) as ExactRecord;
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(candidate, key);
      if (!descriptor?.enumerable || !("value" in descriptor)) fail(code);
      result[key] = descriptor.value;
    }
    return result;
  } catch (error) {
    if (error instanceof Eip1559FeeEditError) throw error;
    fail(code);
  }
}

function hash(value: unknown, code: Eip1559FeeEditFailureCode): `0x${string}` {
  if (typeof value !== "string" || !FINGERPRINT.test(value)) fail(code);
  return value as `0x${string}`;
}

function canonicalTime(
  value: unknown,
  code: Eip1559FeeEditFailureCode,
): number {
  if (
    !Number.isSafeInteger(value) ||
    (value as number) <= 0 ||
    (value as number) > MAX_DATE_MS
  )
    fail(code);
  return value as number;
}

function canonicalSourceTime(value: unknown): number {
  if (
    !Number.isSafeInteger(value) ||
    (value as number) <= 0 ||
    (value as number) > MAX_DATE_MS
  )
    fail("invalid-source");
  return value as number;
}

function canonicalSourceProfile(
  candidate: unknown,
): Eip1559FeeEditSourceProfile {
  if (
    candidate !== EIP1559_FEE_EDIT_SOURCE_PROFILES[0] &&
    candidate !== EIP1559_FEE_EDIT_SOURCE_PROFILES[1] &&
    candidate !== EIP1559_FEE_EDIT_SOURCE_PROFILES[2]
  )
    fail("unsupported-profile");
  return candidate;
}

function canonicalSource(candidate: unknown): Readonly<Eip1559FeeEditSource> {
  const record = exactRecord(
    candidate,
    [
      "operationId",
      "profile",
      "chainId",
      "configFingerprint",
      "preflightFingerprint",
      "signerId",
      "signerAddress",
      "unsignedTransaction",
      "state",
      "createdAt",
      "updatedAt",
    ],
    "invalid-source",
  );
  if (record.state !== "reviewing") fail("source-not-reviewing");
  const profile = canonicalSourceProfile(record.profile);
  if (
    typeof record.operationId !== "string" ||
    !OPERATION_ID.test(record.operationId)
  )
    fail("invalid-source");
  let chainId: Eip155ChainId;
  try {
    const canonical = canonicalizeEip155ChainId(record.chainId);
    if (!chainSigningProfile(canonical, sourceOperations[profile]))
      fail("invalid-source");
    chainId = canonical;
  } catch (error) {
    if (error instanceof Eip1559FeeEditError) throw error;
    fail("invalid-source");
  }
  if (
    typeof record.signerId !== "string" ||
    typeof record.signerAddress !== "string" ||
    !SIGNER_ID.test(record.signerId)
  )
    fail("invalid-source");
  let signerAddress: string;
  try {
    signerAddress = getAddress(record.signerAddress);
  } catch {
    fail("invalid-source");
  }
  const signerMatch = SIGNER_ID.exec(record.signerId);
  if (
    signerAddress !== record.signerAddress ||
    signerAddress === ZERO_ADDRESS ||
    signerMatch?.[2] !== signerAddress.toLowerCase()
  )
    fail("invalid-source");
  // transaction_operations stores the same safe-integer Unix milliseconds as
  // its profile preflight and execution clocks. Never convert this durable
  // revision fence: a seconds conversion would make every live review stale.
  const createdAt = canonicalSourceTime(record.createdAt);
  const updatedAt = canonicalSourceTime(record.updatedAt);
  if (updatedAt < createdAt) fail("invalid-source");
  if (
    typeof record.unsignedTransaction !== "string" ||
    record.unsignedTransaction.length >
      maximumStoredTransactionBytes(profile) * 2 + 2 ||
    !TYPE_2_TRANSACTION.test(record.unsignedTransaction)
  )
    fail("invalid-source");
  return Object.freeze({
    operationId: record.operationId as `txop:${string}`,
    profile,
    chainId,
    configFingerprint: hash(record.configFingerprint, "invalid-source"),
    preflightFingerprint: hash(record.preflightFingerprint, "invalid-source"),
    signerId: record.signerId as `local:${string}:${string}`,
    signerAddress,
    unsignedTransaction: record.unsignedTransaction as `0x02${string}`,
    state: "reviewing" as const,
    createdAt,
    updatedAt,
  });
}

function uintFee(candidate: unknown): bigint {
  if (
    typeof candidate !== "bigint" ||
    candidate < 0n ||
    candidate > MAX_EIP1559_FEE_EDIT_FEE_PER_GAS
  )
    fail("invalid-fees");
  return candidate;
}

function canonicalFees(candidate: unknown): Readonly<{
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
}> {
  const record = exactRecord(
    candidate,
    ["maxFeePerGas", "maxPriorityFeePerGas"],
    "invalid-fees",
  );
  const maxFeePerGas = uintFee(record.maxFeePerGas);
  const maxPriorityFeePerGas = uintFee(record.maxPriorityFeePerGas);
  if (maxFeePerGas === 0n || maxPriorityFeePerGas > maxFeePerGas)
    fail("invalid-fees");
  return Object.freeze({ maxFeePerGas, maxPriorityFeePerGas });
}

function framedFingerprint(fields: readonly string[]): `0x${string}` {
  const encoded = fields.map((field) => toUtf8Bytes(field));
  const length = encoded.reduce((total, field) => total + field.length + 4, 0);
  const framed = new Uint8Array(length);
  const view = new DataView(framed.buffer);
  let offset = 0;
  for (const field of encoded) {
    view.setUint32(offset, field.length, false);
    offset += 4;
    framed.set(field, offset);
    offset += field.length;
  }
  return keccak256(framed) as `0x${string}`;
}

function transactionFingerprint(
  transaction: Omit<Eip1559FeeEditTransaction, "fingerprint">,
): `0x${string}` {
  return framedFingerprint([
    "wren.eip1559-fee-edit.transaction.v1",
    transaction.chainId,
    transaction.nonce.toString(),
    transaction.to ?? "",
    transaction.value.toString(),
    transaction.data,
    transaction.gasLimit.toString(),
    transaction.maxFeePerGas.toString(),
    transaction.maxPriorityFeePerGas.toString(),
    "access-list:empty",
    transaction.unsignedSerialized,
  ]);
}

function sourceFingerprint(source: Eip1559FeeEditSource): `0x${string}` {
  return framedFingerprint([
    "wren.eip1559-fee-edit.source.v1",
    source.operationId,
    source.profile,
    source.chainId,
    source.configFingerprint,
    source.preflightFingerprint,
    source.signerId,
    source.signerAddress,
    source.unsignedTransaction,
    source.state,
    source.createdAt.toString(),
    source.updatedAt.toString(),
  ]);
}

function serialize(
  transaction: Readonly<{
    chainId: Eip155ChainId;
    nonce: bigint;
    to: string | null;
    value: bigint;
    data: `0x${string}`;
    gasLimit: bigint;
    maxFeePerGas: bigint;
    maxPriorityFeePerGas: bigint;
  }>,
): `0x02${string}` {
  try {
    if (transaction.nonce > BigInt(Number.MAX_SAFE_INTEGER))
      fail("invalid-source");
    const serialized = Transaction.from({
      type: 2,
      chainId: BigInt(transaction.chainId.slice("eip155:".length)),
      nonce: Number(transaction.nonce),
      to: transaction.to,
      value: transaction.value,
      data: transaction.data,
      gasLimit: transaction.gasLimit,
      maxFeePerGas: transaction.maxFeePerGas,
      maxPriorityFeePerGas: transaction.maxPriorityFeePerGas,
      accessList: [],
    }).unsignedSerialized;
    if (
      !TYPE_2_TRANSACTION.test(serialized) ||
      serialized.length > MAX_EIP1559_FEE_EDIT_UNSIGNED_BYTES * 2 + 2
    )
      fail("invalid-source");
    return serialized as `0x02${string}`;
  } catch (error) {
    if (error instanceof Eip1559FeeEditError) throw error;
    fail("invalid-source");
  }
}

function canonicalOriginal(
  source: Eip1559FeeEditSource,
): Eip1559FeeEditTransaction {
  let transaction: Transaction;
  try {
    transaction = Transaction.from(source.unsignedTransaction);
  } catch {
    fail("invalid-source");
  }
  if (
    transaction.type !== 2 ||
    transaction.signature !== null ||
    transaction.chainId !== BigInt(source.chainId.slice("eip155:".length)) ||
    !Number.isSafeInteger(transaction.nonce) ||
    transaction.nonce < 0 ||
    (transaction.to === null &&
      (source.profile !== GENERIC_CONTRACT_CALL_PROFILE ||
        transaction.data === "0x")) ||
    transaction.to === ZERO_ADDRESS ||
    transaction.data.length > MAX_EIP1559_FEE_EDIT_DATA_BYTES * 2 + 2 ||
    transaction.gasLimit < 1n ||
    transaction.gasLimit > MAX_EIP1559_FEE_EDIT_GAS_LIMIT ||
    transaction.maxFeePerGas === null ||
    transaction.maxPriorityFeePerGas === null ||
    transaction.maxFeePerGas < 1n ||
    transaction.maxFeePerGas > MAX_EIP1559_FEE_EDIT_FEE_PER_GAS ||
    transaction.maxPriorityFeePerGas < 0n ||
    transaction.maxPriorityFeePerGas > transaction.maxFeePerGas ||
    transaction.gasLimit * transaction.maxFeePerGas > MAX_UINT256 ||
    transaction.value + transaction.gasLimit * transaction.maxFeePerGas >
      MAX_UINT256 ||
    transaction.accessList === null ||
    transaction.accessList.length !== 0 ||
    transaction.unsignedSerialized !== source.unsignedTransaction ||
    (source.profile === "native-transfer-type2-v1" &&
      transaction.data !== "0x") ||
    (source.profile === "erc20-transfer-type2-v1" &&
      (transaction.value !== 0n || !ERC20_TRANSFER_DATA.test(transaction.data)))
  )
    fail("invalid-source");
  const base = Object.freeze({
    type: "eip1559" as const,
    chainId: source.chainId,
    nonce: BigInt(transaction.nonce),
    to: transaction.to,
    value: transaction.value,
    data: transaction.data as `0x${string}`,
    gasLimit: transaction.gasLimit,
    maxFeePerGas: transaction.maxFeePerGas,
    maxPriorityFeePerGas: transaction.maxPriorityFeePerGas,
    accessList: Object.freeze([]) as readonly [],
    unsignedSerialized: source.unsignedTransaction,
  });
  return Object.freeze({ ...base, fingerprint: transactionFingerprint(base) });
}

function editTransaction(
  original: Eip1559FeeEditTransaction,
  fees: Readonly<{ maxFeePerGas: bigint; maxPriorityFeePerGas: bigint }>,
): Eip1559FeeEditTransaction {
  if (
    !matchesSigningFeeModel(original.chainId, fees.maxPriorityFeePerGas) ||
    original.gasLimit * fees.maxFeePerGas > MAX_UINT256 ||
    original.value + original.gasLimit * fees.maxFeePerGas > MAX_UINT256
  )
    fail("invalid-fees");
  const unsignedSerialized = serialize({
    ...original,
    maxFeePerGas: fees.maxFeePerGas,
    maxPriorityFeePerGas: fees.maxPriorityFeePerGas,
  });
  const base = Object.freeze({
    type: "eip1559" as const,
    chainId: original.chainId,
    nonce: original.nonce,
    to: original.to,
    value: original.value,
    data: original.data,
    gasLimit: original.gasLimit,
    maxFeePerGas: fees.maxFeePerGas,
    maxPriorityFeePerGas: fees.maxPriorityFeePerGas,
    accessList: Object.freeze([]) as readonly [],
    unsignedSerialized,
  });
  return Object.freeze({ ...base, fingerprint: transactionFingerprint(base) });
}

function sameNonFeeFields(
  original: Eip1559FeeEditTransaction,
  edited: Eip1559FeeEditTransaction,
): boolean {
  return (
    original.chainId === edited.chainId &&
    original.nonce === edited.nonce &&
    original.to === edited.to &&
    original.value === edited.value &&
    original.data === edited.data &&
    original.gasLimit === edited.gasLimit &&
    original.accessList.length === 0 &&
    edited.accessList.length === 0
  );
}

function preparationFingerprint(
  sourceHash: `0x${string}`,
  original: Eip1559FeeEditTransaction,
  edited: Eip1559FeeEditTransaction,
  observedAtMs: number,
  expiresAtMs: number,
): `0x${string}` {
  return framedFingerprint([
    "wren.eip1559-fee-edit.preparation.v1",
    EIP1559_FEE_EDIT_PROFILE,
    sourceHash,
    original.fingerprint,
    edited.fingerprint,
    (edited.maxFeePerGas - edited.maxPriorityFeePerGas).toString(),
    edited.maxPriorityFeePerGas.toString(),
    edited.maxFeePerGas.toString(),
    observedAtMs.toString(),
    expiresAtMs.toString(),
  ]);
}

/**
 * Captures one exact user fee choice without refreshing or replacing it. The
 * result must still pass a fresh profile-specific RPC preflight before review.
 */
export function prepareEip1559FeeEdit(
  candidate: unknown,
): Eip1559FeeEditPreparation {
  const record = exactRecord(
    candidate,
    ["source", "fees", "observedAtMs", "expiresAtMs"],
    "invalid-shape",
  );
  const source = canonicalSource(record.source);
  const original = canonicalOriginal(source);
  const fees = canonicalFees(record.fees);
  if (
    fees.maxFeePerGas === original.maxFeePerGas &&
    fees.maxPriorityFeePerGas === original.maxPriorityFeePerGas
  )
    fail("fees-unchanged");
  const observedAtMs = canonicalTime(record.observedAtMs, "invalid-expiry");
  const expiresAtMs = canonicalTime(record.expiresAtMs, "invalid-expiry");
  const sourceUpdatedAtMs = source.updatedAt;
  if (
    observedAtMs < sourceUpdatedAtMs ||
    expiresAtMs <= observedAtMs ||
    expiresAtMs > observedAtMs + MAX_EIP1559_FEE_EDIT_TTL_MS
  )
    fail("invalid-expiry");
  const edited = editTransaction(original, fees);
  if (
    !sameNonFeeFields(original, edited) ||
    edited.unsignedSerialized === original.unsignedSerialized ||
    edited.fingerprint === original.fingerprint
  )
    fail("invariant-violation");
  const sourceHash = sourceFingerprint(source);
  const feeEvidence = Object.freeze({
    policy: "user-override" as const,
    maxBaseFeePerGas: fees.maxFeePerGas - fees.maxPriorityFeePerGas,
    maxPriorityFeePerGas: fees.maxPriorityFeePerGas,
    maxFeePerGas: fees.maxFeePerGas,
  });
  return Object.freeze({
    kind: "eip1559-fee-edit-preparation" as const,
    phase: "user-fees-prepared" as const,
    schemaVersion: 1 as const,
    profile: EIP1559_FEE_EDIT_PROFILE,
    confirmable: false as const,
    signable: false as const,
    broadcastable: false as const,
    source,
    sourceFingerprint: sourceHash,
    original,
    edited,
    fees: feeEvidence,
    observedAtMs,
    expiresAtMs,
    fingerprint: preparationFingerprint(
      sourceHash,
      original,
      edited,
      observedAtMs,
      expiresAtMs,
    ),
  });
}

function sameTransaction(
  candidate: unknown,
  expected: Eip1559FeeEditTransaction,
): boolean {
  const record = exactRecord(
    candidate,
    [
      "type",
      "chainId",
      "nonce",
      "to",
      "value",
      "data",
      "gasLimit",
      "maxFeePerGas",
      "maxPriorityFeePerGas",
      "accessList",
      "unsignedSerialized",
      "fingerprint",
    ],
    "invalid-preparation",
  );
  return (
    record.type === expected.type &&
    record.chainId === expected.chainId &&
    record.nonce === expected.nonce &&
    record.to === expected.to &&
    record.value === expected.value &&
    record.data === expected.data &&
    record.gasLimit === expected.gasLimit &&
    record.maxFeePerGas === expected.maxFeePerGas &&
    record.maxPriorityFeePerGas === expected.maxPriorityFeePerGas &&
    isExactEmptyArray(record.accessList) &&
    record.unsignedSerialized === expected.unsignedSerialized &&
    record.fingerprint === expected.fingerprint
  );
}

function isExactEmptyArray(candidate: unknown): candidate is readonly [] {
  try {
    if (
      !Array.isArray(candidate) ||
      Object.getPrototypeOf(candidate) !== Array.prototype
    )
      return false;
    const length = Object.getOwnPropertyDescriptor(candidate, "length");
    return (
      length !== undefined &&
      "value" in length &&
      length.value === 0 &&
      length.enumerable === false &&
      Reflect.ownKeys(candidate).length === 1
    );
  } catch {
    return false;
  }
}

/** Strict snapshot for the later profile-specific preflight handoff. */
export function revalidateEip1559FeeEditPreparation(
  candidate: unknown,
): Eip1559FeeEditPreparation {
  const record = exactRecord(
    candidate,
    [
      "kind",
      "phase",
      "schemaVersion",
      "profile",
      "confirmable",
      "signable",
      "broadcastable",
      "source",
      "sourceFingerprint",
      "original",
      "edited",
      "fees",
      "observedAtMs",
      "expiresAtMs",
      "fingerprint",
    ],
    "invalid-preparation",
  );
  if (
    record.kind !== "eip1559-fee-edit-preparation" ||
    record.phase !== "user-fees-prepared" ||
    record.schemaVersion !== 1 ||
    record.profile !== EIP1559_FEE_EDIT_PROFILE ||
    record.confirmable !== false ||
    record.signable !== false ||
    record.broadcastable !== false
  )
    fail("invalid-preparation");
  const feeRecord = exactRecord(
    record.fees,
    ["policy", "maxBaseFeePerGas", "maxPriorityFeePerGas", "maxFeePerGas"],
    "invalid-preparation",
  );
  if (feeRecord.policy !== "user-override") fail("invalid-preparation");
  let rebuilt: Eip1559FeeEditPreparation;
  try {
    rebuilt = prepareEip1559FeeEdit({
      source: record.source,
      fees: {
        maxFeePerGas: feeRecord.maxFeePerGas,
        maxPriorityFeePerGas: feeRecord.maxPriorityFeePerGas,
      },
      observedAtMs: record.observedAtMs,
      expiresAtMs: record.expiresAtMs,
    });
  } catch {
    fail("invalid-preparation");
  }
  if (
    record.sourceFingerprint !== rebuilt.sourceFingerprint ||
    feeRecord.maxBaseFeePerGas !== rebuilt.fees.maxBaseFeePerGas ||
    !sameTransaction(record.original, rebuilt.original) ||
    !sameTransaction(record.edited, rebuilt.edited) ||
    record.fingerprint !== rebuilt.fingerprint
  )
    fail("invalid-preparation");
  return rebuilt;
}
