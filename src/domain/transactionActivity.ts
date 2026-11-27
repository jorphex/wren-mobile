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

const ACTIVITY_KEYS = Object.freeze([
  "kind",
  "operationId",
  "chainId",
  "from",
  "to",
  "valueBaseUnits",
  "nonce",
  "transactionHash",
  "createdAt",
  "updatedAt",
  "status",
  "confirmations",
  "receipt",
  "reorged",
] as const);
const OUTBOX_KEYS = Object.freeze([
  "operationId",
  "profile",
  "chainId",
  "signerAddress",
  "state",
  "rawTransaction",
  "transactionHash",
  "createdAt",
  "updatedAt",
] as const);
const RECONCILIATION_KEYS = Object.freeze([
  "receipt",
  "receiptBlock",
  "latestBlock",
  "transaction",
  "observedAt",
] as const);
const RECEIPT_KEYS = Object.freeze([
  "transactionHash",
  "blockHash",
  "blockNumber",
  "status",
] as const);
const HASH = /^0x[0-9a-f]{64}$/;
const OPERATION_ID = /^txop:[0-9a-f]{32}$/;
const QUANTITY = /^0x(?:0|[1-9a-f][0-9a-f]*)$/;
const MAX_UINT256 = (1n << 256n) - 1n;
const RAW_TYPE_2_TRANSACTION = /^0x02(?:[0-9a-f]{2})+$/;
const RAW_TYPE_4_TRANSACTION = /^0x04(?:[0-9a-f]{2})+$/;
const MAX_NATIVE_TRANSFER_GAS_LIMIT = 12_500_000n;
const MAX_NATIVE_TRANSFER_FEE_PER_GAS = 9_999_000_000_000n;
const MAX_EARN_CALL_DATA_BYTES = 768;
const NATIVE_TRANSFER_PROFILE = "native-transfer-type2-v1";
const CONTRACT_CALL_PROFILE = GENERIC_CONTRACT_CALL_PROFILE;
const EARN_WORKFLOW_PROFILE = "earn-workflow-contract-call-type2-v1";
const ERC20_TRANSFER_PROFILE = "erc20-transfer-type2-v1";
const EIP7702_REVOCATION_PROFILE = "eip7702-self-revocation-type4-v1";
const ERC20_TRANSFER_DATA =
  /^0xa9059cbb000000000000000000000000(?!0000000000000000000000000000000000000000)[0-9a-f]{40}[0-9a-f]{64}$/;
const SECP256K1_HALF_ORDER =
  0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0n;
const MAX_JSON_BYTES = 64 * 1024;
const MAX_JSON_DEPTH = 32;
const MAX_JSON_NODES = 4_096;
const MAX_JSON_KEY_BYTES = 1_024;

export const TRANSACTION_CONFIRMATIONS_REQUIRED = 1n;

export const TRANSACTION_ACTIVITY_VALIDATION = Object.freeze({
  InvalidOperation: "invalid-operation",
  InvalidActivity: "invalid-activity",
  InvalidReceipt: "invalid-receipt",
  InvalidBlock: "invalid-block",
  InvalidTransactionObservation: "invalid-transaction-observation",
  InvalidReconciliation: "invalid-reconciliation",
} as const);

export type TransactionActivityErrorCode =
  (typeof TRANSACTION_ACTIVITY_VALIDATION)[keyof typeof TRANSACTION_ACTIVITY_VALIDATION];

export class TransactionActivityError extends Error {
  constructor(readonly code: TransactionActivityErrorCode) {
    super(code);
    this.name = "TransactionActivityError";
  }
}

export type TransactionActivityStatus =
  "signed" | "uncertain" | "submitted" | "confirmed" | "failed" | "reorged";

export interface TransactionReceiptEvidence {
  readonly transactionHash: `0x${string}`;
  readonly blockHash: `0x${string}`;
  readonly blockNumber: `0x${string}`;
  readonly status: 0 | 1;
}

export interface TransactionBlockEvidence {
  readonly number: `0x${string}`;
  readonly hash: `0x${string}`;
}

export interface TransactionHashObservation {
  readonly transactionHash: `0x${string}`;
}

export type TransactionActivitySourceState =
  | "reviewing"
  | "interrupted"
  | "signed"
  | "submitting"
  | "submission-uncertain"
  | "submitted";

/** Minimal snapshot copied from one already-revalidated schema-v9 outbox row. */
export interface TransactionActivitySource {
  readonly operationId: `txop:${string}`;
  readonly profile:
    | typeof NATIVE_TRANSFER_PROFILE
    | typeof CONTRACT_CALL_PROFILE
    | typeof EARN_WORKFLOW_PROFILE
    | typeof ERC20_TRANSFER_PROFILE
    | typeof EIP7702_REVOCATION_PROFILE;
  readonly chainId: `eip155:${string}`;
  readonly signerAddress: string;
  readonly state: TransactionActivitySourceState;
  readonly rawTransaction: string | null;
  readonly transactionHash: string | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

/** Public transaction detail rebuilt only from locally validated signed bytes. */
export interface TransactionActivity {
  readonly kind:
    | "native-transfer"
    | "contract-call"
    | "contract-deployment"
    | "earn-workflow-step"
    | "erc20-transfer"
    | "eip7702-revocation";
  readonly operationId: `txop:${string}`;
  readonly chainId: `eip155:${string}`;
  readonly from: string;
  readonly to: string;
  readonly valueBaseUnits: bigint;
  readonly nonce: bigint;
  readonly transactionHash: `0x${string}`;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly status: TransactionActivityStatus;
  /** Process-local live evidence; it is not durable confirmation authority. */
  readonly confirmations: bigint | null;
  /** The only receipt fields retained by this boundary. */
  readonly receipt: TransactionReceiptEvidence | null;
  /** Process-local history that a previously canonical receipt was displaced. */
  readonly reorged: boolean;
}

export interface TransactionActivityReconciliationInput {
  readonly receipt: unknown;
  readonly receiptBlock: unknown;
  readonly latestBlock: unknown;
  readonly transaction: unknown;
  readonly observedAt: unknown;
}

type ExactRecord = Record<string, unknown>;

function fail(code: TransactionActivityErrorCode): never {
  throw new TransactionActivityError(code);
}

function byteLength(value: string, code: TransactionActivityErrorCode): number {
  try {
    return new TextEncoder().encode(value).byteLength;
  } catch {
    fail(code);
  }
}

function captureExactRecord(
  input: unknown,
  keys: readonly string[],
  code: TransactionActivityErrorCode,
): ExactRecord {
  if (!input || typeof input !== "object" || Array.isArray(input)) fail(code);
  try {
    const prototype = Object.getPrototypeOf(input);
    const ownKeys = Reflect.ownKeys(input);
    if (
      (prototype !== Object.prototype && prototype !== null) ||
      ownKeys.length !== keys.length ||
      ownKeys.some((key) => typeof key !== "string" || !keys.includes(key))
    ) {
      fail(code);
    }
    const snapshot = Object.create(null) as ExactRecord;
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(input, key);
      if (!descriptor?.enumerable || !("value" in descriptor)) fail(code);
      snapshot[key] = descriptor.value;
    }
    return snapshot;
  } catch (error) {
    if (error instanceof TransactionActivityError) throw error;
    fail(code);
  }
}

interface JsonBudget {
  bytes: number;
  nodes: number;
  readonly ancestors: Set<object>;
}

function validateBoundedJsonValue(
  input: unknown,
  budget: JsonBudget,
  depth: number,
  code: TransactionActivityErrorCode,
): void {
  if (depth > MAX_JSON_DEPTH || ++budget.nodes > MAX_JSON_NODES) fail(code);
  if (input === null || typeof input === "boolean") {
    budget.bytes += 5;
  } else if (typeof input === "string") {
    budget.bytes += byteLength(input, code) + 2;
  } else if (typeof input === "number") {
    if (!Number.isFinite(input)) fail(code);
    budget.bytes += 32;
  } else if (typeof input === "object") {
    const object = input as object;
    if (budget.ancestors.has(object)) fail(code);
    budget.ancestors.add(object);
    try {
      if (Array.isArray(object)) {
        const ownKeys = Reflect.ownKeys(object);
        const lengthDescriptor = Object.getOwnPropertyDescriptor(
          object,
          "length",
        );
        if (
          !lengthDescriptor ||
          !("value" in lengthDescriptor) ||
          !Number.isSafeInteger(lengthDescriptor.value) ||
          (lengthDescriptor.value as number) < 0 ||
          ownKeys.length !== (lengthDescriptor.value as number) + 1 ||
          ownKeys[ownKeys.length - 1] !== "length"
        ) {
          fail(code);
        }
        if (lengthDescriptor.enumerable) {
          fail(code);
        }
        const length = lengthDescriptor.value as number;
        budget.bytes += 2 + length;
        for (let index = 0; index < length; index += 1) {
          if (ownKeys[index] !== String(index)) fail(code);
          const descriptor = Object.getOwnPropertyDescriptor(
            object,
            String(index),
          );
          if (!descriptor?.enumerable || !("value" in descriptor)) fail(code);
          validateBoundedJsonValue(descriptor.value, budget, depth + 1, code);
        }
      } else {
        const prototype = Object.getPrototypeOf(object);
        if (prototype !== Object.prototype && prototype !== null) fail(code);
        const ownKeys = Reflect.ownKeys(object);
        budget.bytes += 2 + ownKeys.length;
        for (const key of ownKeys) {
          if (
            typeof key !== "string" ||
            key === "__proto__" ||
            byteLength(key, code) > MAX_JSON_KEY_BYTES
          ) {
            fail(code);
          }
          const descriptor = Object.getOwnPropertyDescriptor(object, key);
          if (!descriptor?.enumerable || !("value" in descriptor)) fail(code);
          budget.bytes += byteLength(key, code) + 4;
          validateBoundedJsonValue(descriptor.value, budget, depth + 1, code);
        }
      }
    } finally {
      budget.ancestors.delete(object);
    }
  } else {
    fail(code);
  }
  if (budget.bytes > MAX_JSON_BYTES) fail(code);
}

function captureBoundedJsonRecord(
  input: unknown,
  code: TransactionActivityErrorCode,
): ExactRecord {
  if (!input || typeof input !== "object" || Array.isArray(input)) fail(code);
  try {
    const prototype = Object.getPrototypeOf(input);
    const ownKeys = Reflect.ownKeys(input);
    if (
      (prototype !== Object.prototype && prototype !== null) ||
      ownKeys.length > MAX_JSON_NODES
    ) {
      fail(code);
    }
    const snapshot = Object.create(null) as ExactRecord;
    for (const key of ownKeys) {
      if (typeof key !== "string" || key === "__proto__") fail(code);
      const descriptor = Object.getOwnPropertyDescriptor(input, key);
      if (!descriptor?.enumerable || !("value" in descriptor)) fail(code);
      snapshot[key] = descriptor.value;
    }
    validateBoundedJsonValue(
      snapshot,
      { bytes: 0, nodes: 0, ancestors: new Set<object>() },
      0,
      code,
    );
    return snapshot;
  } catch (error) {
    if (error instanceof TransactionActivityError) throw error;
    fail(code);
  }
}

function requiredValue(
  record: ExactRecord,
  key: string,
  code: TransactionActivityErrorCode,
): unknown {
  if (!Object.hasOwn(record, key)) fail(code);
  return record[key];
}

function canonicalHash(
  value: unknown,
  code: TransactionActivityErrorCode,
): `0x${string}` {
  if (typeof value !== "string" || value.length !== 66 || !HASH.test(value)) {
    fail(code);
  }
  return value as `0x${string}`;
}

function canonicalQuantity(
  value: unknown,
  code: TransactionActivityErrorCode,
): { readonly text: `0x${string}`; readonly value: bigint } {
  if (typeof value !== "string" || value.length > 66 || !QUANTITY.test(value)) {
    fail(code);
  }
  let parsed: bigint;
  try {
    parsed = BigInt(value);
  } catch {
    fail(code);
  }
  if (parsed > MAX_UINT256) fail(code);
  return Object.freeze({ text: value as `0x${string}`, value: parsed });
}

function canonicalTime(
  value: unknown,
  code: TransactionActivityErrorCode,
): number {
  if (!Number.isSafeInteger(value) || (value as number) <= 0) fail(code);
  return value as number;
}

function canonicalAddress(
  value: unknown,
  code: TransactionActivityErrorCode,
): string {
  if (typeof value !== "string" || value.length !== 42) fail(code);
  let canonical: string;
  try {
    canonical = getAddress(value);
  } catch {
    fail(code);
  }
  if (canonical !== value || canonical === ZeroAddress) fail(code);
  return canonical;
}

function freezeReceipt(
  receipt: TransactionReceiptEvidence,
): TransactionReceiptEvidence {
  return Object.freeze({ ...receipt });
}

function freezeActivity(activity: TransactionActivity): TransactionActivity {
  return Object.freeze({
    ...activity,
    receipt: activity.receipt ? freezeReceipt(activity.receipt) : null,
  });
}

export function parseTransactionReceiptEvidence(
  candidate: unknown,
  expectedHashCandidate: string,
): TransactionReceiptEvidence | null {
  const expectedHash = canonicalHash(
    expectedHashCandidate,
    TRANSACTION_ACTIVITY_VALIDATION.InvalidReceipt,
  );
  if (candidate === null) return null;
  const record = captureBoundedJsonRecord(
    candidate,
    TRANSACTION_ACTIVITY_VALIDATION.InvalidReceipt,
  );
  const transactionHash = canonicalHash(
    requiredValue(
      record,
      "transactionHash",
      TRANSACTION_ACTIVITY_VALIDATION.InvalidReceipt,
    ),
    TRANSACTION_ACTIVITY_VALIDATION.InvalidReceipt,
  );
  const blockHash = canonicalHash(
    requiredValue(
      record,
      "blockHash",
      TRANSACTION_ACTIVITY_VALIDATION.InvalidReceipt,
    ),
    TRANSACTION_ACTIVITY_VALIDATION.InvalidReceipt,
  );
  const blockNumber = canonicalQuantity(
    requiredValue(
      record,
      "blockNumber",
      TRANSACTION_ACTIVITY_VALIDATION.InvalidReceipt,
    ),
    TRANSACTION_ACTIVITY_VALIDATION.InvalidReceipt,
  ).text;
  const statusCandidate = requiredValue(
    record,
    "status",
    TRANSACTION_ACTIVITY_VALIDATION.InvalidReceipt,
  );
  if (
    transactionHash !== expectedHash ||
    (statusCandidate !== "0x0" && statusCandidate !== "0x1")
  ) {
    fail(TRANSACTION_ACTIVITY_VALIDATION.InvalidReceipt);
  }
  return freezeReceipt({
    transactionHash,
    blockHash,
    blockNumber,
    status: statusCandidate === "0x1" ? 1 : 0,
  });
}

export function parseTransactionBlockEvidence(
  candidate: unknown,
): TransactionBlockEvidence {
  const record = captureBoundedJsonRecord(
    candidate,
    TRANSACTION_ACTIVITY_VALIDATION.InvalidBlock,
  );
  const number = canonicalQuantity(
    requiredValue(
      record,
      "number",
      TRANSACTION_ACTIVITY_VALIDATION.InvalidBlock,
    ),
    TRANSACTION_ACTIVITY_VALIDATION.InvalidBlock,
  ).text;
  const hash = canonicalHash(
    requiredValue(record, "hash", TRANSACTION_ACTIVITY_VALIDATION.InvalidBlock),
    TRANSACTION_ACTIVITY_VALIDATION.InvalidBlock,
  );
  return Object.freeze({ number, hash });
}

/**
 * Accepts only exact local-hash transaction evidence whose mining fields are
 * all null. It proves provider awareness, not confirmation or success.
 */
export function parseTransactionHashObservation(
  candidate: unknown,
  expectedHashCandidate: string,
): TransactionHashObservation | null {
  const expectedHash = canonicalHash(
    expectedHashCandidate,
    TRANSACTION_ACTIVITY_VALIDATION.InvalidTransactionObservation,
  );
  if (candidate === null) return null;
  const record = captureBoundedJsonRecord(
    candidate,
    TRANSACTION_ACTIVITY_VALIDATION.InvalidTransactionObservation,
  );
  const transactionHash = canonicalHash(
    requiredValue(
      record,
      "hash",
      TRANSACTION_ACTIVITY_VALIDATION.InvalidTransactionObservation,
    ),
    TRANSACTION_ACTIVITY_VALIDATION.InvalidTransactionObservation,
  );
  if (
    transactionHash !== expectedHash ||
    requiredValue(
      record,
      "blockHash",
      TRANSACTION_ACTIVITY_VALIDATION.InvalidTransactionObservation,
    ) !== null ||
    requiredValue(
      record,
      "blockNumber",
      TRANSACTION_ACTIVITY_VALIDATION.InvalidTransactionObservation,
    ) !== null ||
    requiredValue(
      record,
      "transactionIndex",
      TRANSACTION_ACTIVITY_VALIDATION.InvalidTransactionObservation,
    ) !== null
  ) {
    fail(TRANSACTION_ACTIVITY_VALIDATION.InvalidTransactionObservation);
  }
  return Object.freeze({ transactionHash });
}

function sourceSnapshot(candidate: unknown): TransactionActivitySource {
  const record = captureExactRecord(
    candidate,
    OUTBOX_KEYS,
    TRANSACTION_ACTIVITY_VALIDATION.InvalidOperation,
  );
  if (
    typeof record.operationId !== "string" ||
    record.operationId.length !== 37 ||
    !OPERATION_ID.test(record.operationId)
  ) {
    fail(TRANSACTION_ACTIVITY_VALIDATION.InvalidOperation);
  }
  let chainId: `eip155:${string}`;
  try {
    chainId = canonicalizeEip155ChainId(record.chainId);
  } catch {
    fail(TRANSACTION_ACTIVITY_VALIDATION.InvalidOperation);
  }
  if (chainId !== record.chainId) {
    fail(TRANSACTION_ACTIVITY_VALIDATION.InvalidOperation);
  }
  const signerAddress = canonicalAddress(
    record.signerAddress,
    TRANSACTION_ACTIVITY_VALIDATION.InvalidOperation,
  );
  if (
    record.profile !== NATIVE_TRANSFER_PROFILE &&
    record.profile !== CONTRACT_CALL_PROFILE &&
    record.profile !== EARN_WORKFLOW_PROFILE &&
    record.profile !== ERC20_TRANSFER_PROFILE &&
    record.profile !== EIP7702_REVOCATION_PROFILE
  ) {
    fail(TRANSACTION_ACTIVITY_VALIDATION.InvalidOperation);
  }
  const states = new Set<TransactionActivitySourceState>([
    "reviewing",
    "interrupted",
    "signed",
    "submitting",
    "submission-uncertain",
    "submitted",
  ]);
  if (
    typeof record.state !== "string" ||
    !states.has(record.state as TransactionActivitySourceState)
  ) {
    fail(TRANSACTION_ACTIVITY_VALIDATION.InvalidOperation);
  }
  const state = record.state as TransactionActivitySourceState;
  const createdAt = canonicalTime(
    record.createdAt,
    TRANSACTION_ACTIVITY_VALIDATION.InvalidOperation,
  );
  const updatedAt = canonicalTime(
    record.updatedAt,
    TRANSACTION_ACTIVITY_VALIDATION.InvalidOperation,
  );
  if (updatedAt < createdAt) {
    fail(TRANSACTION_ACTIVITY_VALIDATION.InvalidOperation);
  }
  const unsigned = state === "reviewing" || state === "interrupted";
  if (
    unsigned !==
    (record.rawTransaction === null && record.transactionHash === null)
  ) {
    fail(TRANSACTION_ACTIVITY_VALIDATION.InvalidOperation);
  }
  if (
    !unsigned &&
    (typeof record.rawTransaction !== "string" ||
      typeof record.transactionHash !== "string")
  ) {
    fail(TRANSACTION_ACTIVITY_VALIDATION.InvalidOperation);
  }
  return Object.freeze({
    operationId: record.operationId as `txop:${string}`,
    profile: record.profile,
    chainId,
    signerAddress,
    state,
    rawTransaction: record.rawTransaction as string | null,
    transactionHash: record.transactionHash as string | null,
    createdAt,
    updatedAt,
  });
}

function durableStatus(
  state: TransactionActivitySourceState,
): TransactionActivityStatus | null {
  if (state === "reviewing" || state === "interrupted") return null;
  if (state === "signed") return "signed";
  if (state === "submitting" || state === "submission-uncertain") {
    return "uncertain";
  }
  return "submitted";
}

function validSignedRevocation(
  transaction: Transaction,
  signerAddress: string,
): boolean {
  const authorization = transaction.authorizationList?.[0];
  if (!authorization) return false;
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
    transaction.to === signerAddress &&
    transaction.value === 0n &&
    transaction.data === "0x" &&
    transaction.gasLimit >= 46_000n &&
    transaction.accessList?.length === 0 &&
    transaction.authorizationList?.length === 1 &&
    authorization.address === ZeroAddress &&
    authorization.chainId === transaction.chainId &&
    authorization.nonce === BigInt(transaction.nonce) + 1n &&
    BigInt(authorization.signature.r) !== 0n &&
    BigInt(authorization.signature._s) !== 0n &&
    BigInt(authorization.signature._s) <= SECP256K1_HALF_ORDER &&
    authority === signerAddress
  );
}

/**
 * Creates the public activity snapshot from one independently revalidated
 * profile-aware outbox row. No remote transaction detail is trusted or retained.
 */
export function createTransactionActivity(
  candidate: unknown,
): TransactionActivity | null {
  const source = sourceSnapshot(candidate);
  const status = durableStatus(source.state);
  if (status === null) return null;
  if (source.rawTransaction === null || source.transactionHash === null) {
    fail(TRANSACTION_ACTIVITY_VALIDATION.InvalidOperation);
  }
  if (
    source.rawTransaction.length < 6 ||
    source.rawTransaction.length >
      maximumStoredTransactionBytes(source.profile) * 2 + 2 ||
    source.rawTransaction.length % 2 !== 0 ||
    !(
      source.profile === EIP7702_REVOCATION_PROFILE
        ? RAW_TYPE_4_TRANSACTION
        : RAW_TYPE_2_TRANSACTION
    ).test(source.rawTransaction)
  ) {
    fail(TRANSACTION_ACTIVITY_VALIDATION.InvalidOperation);
  }
  let transaction: Transaction;
  try {
    transaction = Transaction.from(source.rawTransaction);
  } catch {
    fail(TRANSACTION_ACTIVITY_VALIDATION.InvalidOperation);
  }
  let signatureValid = false;
  try {
    const signature = transaction.signature;
    signatureValid =
      signature !== null &&
      transaction.isValid() &&
      BigInt(signature.r) !== 0n &&
      BigInt(signature._s) !== 0n &&
      BigInt(signature._s) <= SECP256K1_HALF_ORDER;
  } catch {
    fail(TRANSACTION_ACTIVITY_VALIDATION.InvalidOperation);
  }
  if (
    !signatureValid ||
    transaction.type !==
      (source.profile === EIP7702_REVOCATION_PROFILE ? 4 : 2) ||
    transaction.serialized !== source.rawTransaction ||
    !Number.isSafeInteger(transaction.nonce) ||
    transaction.nonce < 0 ||
    transaction.from !== source.signerAddress ||
    (transaction.to === null &&
      (source.profile !== CONTRACT_CALL_PROFILE ||
        transaction.data === "0x")) ||
    transaction.to === ZeroAddress ||
    transaction.gasLimit < 1n ||
    transaction.gasLimit > MAX_NATIVE_TRANSFER_GAS_LIMIT ||
    transaction.maxPriorityFeePerGas === null ||
    transaction.maxFeePerGas === null ||
    transaction.maxPriorityFeePerGas < 0n ||
    transaction.maxFeePerGas < transaction.maxPriorityFeePerGas ||
    transaction.maxFeePerGas > MAX_NATIVE_TRANSFER_FEE_PER_GAS ||
    transaction.accessList === null ||
    transaction.accessList.length !== 0 ||
    transaction.hash !== source.transactionHash ||
    keccak256(source.rawTransaction) !== source.transactionHash ||
    transaction.chainId.toString() !== source.chainId.slice("eip155:".length)
  ) {
    fail(TRANSACTION_ACTIVITY_VALIDATION.InvalidOperation);
  }
  if (
    (source.profile === NATIVE_TRANSFER_PROFILE && transaction.data !== "0x") ||
    (source.profile === CONTRACT_CALL_PROFILE &&
      transaction.data.length > MAX_CONTRACT_CALL_DATA_BYTES * 2 + 2) ||
    (source.profile === EARN_WORKFLOW_PROFILE &&
      transaction.data.length > MAX_EARN_CALL_DATA_BYTES * 2 + 2) ||
    (source.profile === ERC20_TRANSFER_PROFILE &&
      (transaction.value !== 0n ||
        !ERC20_TRANSFER_DATA.test(transaction.data))) ||
    (source.profile === EIP7702_REVOCATION_PROFILE &&
      !validSignedRevocation(transaction, source.signerAddress))
  ) {
    fail(TRANSACTION_ACTIVITY_VALIDATION.InvalidOperation);
  }
  return freezeActivity({
    kind:
      source.profile === NATIVE_TRANSFER_PROFILE
        ? "native-transfer"
        : source.profile === ERC20_TRANSFER_PROFILE
          ? "erc20-transfer"
          : source.profile === EIP7702_REVOCATION_PROFILE
            ? "eip7702-revocation"
            : source.profile === EARN_WORKFLOW_PROFILE
              ? "earn-workflow-step"
              : transaction.to === null
                ? "contract-deployment"
                : "contract-call",
    operationId: source.operationId,
    chainId: source.chainId,
    from: transaction.from,
    to:
      transaction.to ??
      getCreateAddress({ from: transaction.from, nonce: transaction.nonce }),
    valueBaseUnits: transaction.value,
    nonce: BigInt(transaction.nonce),
    transactionHash: source.transactionHash as `0x${string}`,
    createdAt: source.createdAt,
    updatedAt: source.updatedAt,
    status,
    confirmations: null,
    receipt: null,
    reorged: false,
  });
}

function exactReceipt(
  candidate: unknown,
  expectedHash: string,
): TransactionReceiptEvidence | null {
  if (candidate === null) return null;
  const record = captureExactRecord(
    candidate,
    RECEIPT_KEYS,
    TRANSACTION_ACTIVITY_VALIDATION.InvalidActivity,
  );
  return parseTransactionReceiptEvidence(
    {
      transactionHash: record.transactionHash,
      blockHash: record.blockHash,
      blockNumber: record.blockNumber,
      status:
        record.status === 0
          ? "0x0"
          : record.status === 1
            ? "0x1"
            : record.status,
    },
    expectedHash,
  );
}

function activitySnapshot(candidate: unknown): TransactionActivity {
  const record = captureExactRecord(
    candidate,
    ACTIVITY_KEYS,
    TRANSACTION_ACTIVITY_VALIDATION.InvalidActivity,
  );
  if (
    (record.kind !== "native-transfer" &&
      record.kind !== "contract-call" &&
      record.kind !== "contract-deployment" &&
      record.kind !== "earn-workflow-step" &&
      record.kind !== "erc20-transfer" &&
      record.kind !== "eip7702-revocation") ||
    typeof record.operationId !== "string" ||
    !OPERATION_ID.test(record.operationId)
  ) {
    fail(TRANSACTION_ACTIVITY_VALIDATION.InvalidActivity);
  }
  let chainId: `eip155:${string}`;
  try {
    chainId = canonicalizeEip155ChainId(record.chainId);
  } catch {
    fail(TRANSACTION_ACTIVITY_VALIDATION.InvalidActivity);
  }
  if (chainId !== record.chainId) {
    fail(TRANSACTION_ACTIVITY_VALIDATION.InvalidActivity);
  }
  const from = canonicalAddress(
    record.from,
    TRANSACTION_ACTIVITY_VALIDATION.InvalidActivity,
  );
  const to = canonicalAddress(
    record.to,
    TRANSACTION_ACTIVITY_VALIDATION.InvalidActivity,
  );
  if (
    typeof record.valueBaseUnits !== "bigint" ||
    record.valueBaseUnits < 0n ||
    record.valueBaseUnits > MAX_UINT256 ||
    typeof record.nonce !== "bigint" ||
    record.nonce < 0n ||
    record.nonce > BigInt(Number.MAX_SAFE_INTEGER)
  ) {
    fail(TRANSACTION_ACTIVITY_VALIDATION.InvalidActivity);
  }
  const transactionHash = canonicalHash(
    record.transactionHash,
    TRANSACTION_ACTIVITY_VALIDATION.InvalidActivity,
  );
  const createdAt = canonicalTime(
    record.createdAt,
    TRANSACTION_ACTIVITY_VALIDATION.InvalidActivity,
  );
  const updatedAt = canonicalTime(
    record.updatedAt,
    TRANSACTION_ACTIVITY_VALIDATION.InvalidActivity,
  );
  if (updatedAt < createdAt) {
    fail(TRANSACTION_ACTIVITY_VALIDATION.InvalidActivity);
  }
  const statuses = new Set<TransactionActivityStatus>([
    "signed",
    "uncertain",
    "submitted",
    "confirmed",
    "failed",
    "reorged",
  ]);
  if (
    typeof record.status !== "string" ||
    !statuses.has(record.status as TransactionActivityStatus) ||
    typeof record.reorged !== "boolean"
  ) {
    fail(TRANSACTION_ACTIVITY_VALIDATION.InvalidActivity);
  }
  const status = record.status as TransactionActivityStatus;
  const receipt = exactReceipt(record.receipt, transactionHash);
  const confirmations = record.confirmations;
  if (
    confirmations !== null &&
    (typeof confirmations !== "bigint" || confirmations <= 0n)
  ) {
    fail(TRANSACTION_ACTIVITY_VALIDATION.InvalidActivity);
  }
  const receiptBacked = status === "confirmed" || status === "failed";
  if (
    receiptBacked !== (receipt !== null) ||
    receiptBacked !== (confirmations !== null) ||
    (status === "confirmed" &&
      ((confirmations as bigint) < TRANSACTION_CONFIRMATIONS_REQUIRED ||
        receipt?.status !== 1)) ||
    (status === "failed" &&
      ((confirmations as bigint) < TRANSACTION_CONFIRMATIONS_REQUIRED ||
        receipt?.status !== 0)) ||
    (status === "reorged" && !record.reorged)
  ) {
    fail(TRANSACTION_ACTIVITY_VALIDATION.InvalidActivity);
  }
  return freezeActivity({
    kind: record.kind,
    operationId: record.operationId as `txop:${string}`,
    chainId,
    from,
    to,
    valueBaseUnits: record.valueBaseUnits as bigint,
    nonce: record.nonce as bigint,
    transactionHash,
    createdAt,
    updatedAt,
    status,
    confirmations: confirmations as bigint | null,
    receipt,
    reorged: record.reorged,
  });
}

/**
 * Rebuilds a caller-supplied public activity as newly owned, deeply frozen
 * data. This is the trust boundary for retained or restored observations.
 */
export function revalidateTransactionActivity(
  candidate: unknown,
): TransactionActivity {
  return activitySnapshot(candidate);
}

function semanticActivityEqual(
  left: TransactionActivity,
  right: TransactionActivity,
): boolean {
  return (
    left.status === right.status &&
    left.confirmations === right.confirmations &&
    left.reorged === right.reorged &&
    left.receipt?.transactionHash === right.receipt?.transactionHash &&
    left.receipt?.blockHash === right.receipt?.blockHash &&
    left.receipt?.blockNumber === right.receipt?.blockNumber &&
    left.receipt?.status === right.receipt?.status
  );
}

function withLifecycle(
  current: TransactionActivity,
  update: Pick<
    TransactionActivity,
    "status" | "confirmations" | "receipt" | "reorged"
  >,
  observedAt: number,
): TransactionActivity {
  const candidate = freezeActivity({
    ...current,
    ...update,
    updatedAt: observedAt,
  });
  return semanticActivityEqual(current, candidate)
    ? current
    : activitySnapshot(candidate);
}

/**
 * Reduces one complete network observation. The first canonical receipt is
 * user-visible confirmation; it is deliberately not a finality claim.
 * Parser/RPC failures throw so the application can retain `current` unchanged.
 */
export function reconcileTransactionActivity(
  currentCandidate: unknown,
  inputCandidate: TransactionActivityReconciliationInput,
): TransactionActivity {
  const current = activitySnapshot(currentCandidate);
  const input = captureExactRecord(
    inputCandidate,
    RECONCILIATION_KEYS,
    TRANSACTION_ACTIVITY_VALIDATION.InvalidReconciliation,
  );
  const observedAt = canonicalTime(
    input.observedAt,
    TRANSACTION_ACTIVITY_VALIDATION.InvalidReconciliation,
  );
  if (observedAt < current.updatedAt) {
    fail(TRANSACTION_ACTIVITY_VALIDATION.InvalidReconciliation);
  }
  const receipt = parseTransactionReceiptEvidence(
    input.receipt,
    current.transactionHash,
  );
  const transaction = parseTransactionHashObservation(
    input.transaction,
    current.transactionHash,
  );

  let receiptBlock: TransactionBlockEvidence | null = null;
  let latestBlock: TransactionBlockEvidence | null = null;
  if (receipt === null) {
    if (input.receiptBlock !== null || input.latestBlock !== null) {
      fail(TRANSACTION_ACTIVITY_VALIDATION.InvalidReconciliation);
    }
  } else {
    if (input.receiptBlock === null || input.latestBlock === null) {
      fail(TRANSACTION_ACTIVITY_VALIDATION.InvalidReconciliation);
    }
    receiptBlock = parseTransactionBlockEvidence(input.receiptBlock);
    latestBlock = parseTransactionBlockEvidence(input.latestBlock);
  }

  if (current.status === "signed") return current;

  if (receipt === null) {
    if (current.receipt !== null) {
      return withLifecycle(
        current,
        {
          status: "reorged",
          confirmations: null,
          receipt: null,
          reorged: true,
        },
        observedAt,
      );
    }
    if (current.status === "reorged") {
      return withLifecycle(
        current,
        {
          status: "submitted",
          confirmations: null,
          receipt: null,
          reorged: true,
        },
        observedAt,
      );
    }
    if (
      transaction !== null &&
      (current.status === "uncertain" || current.status === "submitted")
    ) {
      return withLifecycle(
        current,
        {
          status: "submitted",
          confirmations: null,
          receipt: null,
          reorged: current.reorged,
        },
        observedAt,
      );
    }
    return current;
  }

  if (!receiptBlock || !latestBlock) {
    fail(TRANSACTION_ACTIVITY_VALIDATION.InvalidReconciliation);
  }
  const receiptCanonical =
    receiptBlock.number === receipt.blockNumber &&
    receiptBlock.hash === receipt.blockHash;
  if (!receiptCanonical) {
    return current.receipt === null
      ? current
      : withLifecycle(
          current,
          {
            status: "reorged",
            confirmations: null,
            receipt: null,
            reorged: true,
          },
          observedAt,
        );
  }

  const receiptNumber = canonicalQuantity(
    receiptBlock.number,
    TRANSACTION_ACTIVITY_VALIDATION.InvalidReconciliation,
  ).value;
  const latestNumber = canonicalQuantity(
    latestBlock.number,
    TRANSACTION_ACTIVITY_VALIDATION.InvalidReconciliation,
  ).value;
  if (latestNumber < receiptNumber) {
    fail(TRANSACTION_ACTIVITY_VALIDATION.InvalidReconciliation);
  }
  const confirmations = latestNumber - receiptNumber + 1n;
  const reorged =
    current.reorged ||
    (current.receipt !== null &&
      (current.receipt.blockHash !== receipt.blockHash ||
        current.receipt.blockNumber !== receipt.blockNumber)) ||
    (current.confirmations !== null && confirmations < current.confirmations);
  const status: TransactionActivityStatus =
    receipt.status === 1 ? "confirmed" : "failed";
  return withLifecycle(
    current,
    {
      status,
      confirmations,
      receipt,
      reorged,
    },
    observedAt,
  );
}
