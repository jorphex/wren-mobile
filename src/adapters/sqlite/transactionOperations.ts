import {
  chainSigningProfile,
  signingProfileReference,
  type ChainSigningOperation,
} from "../../domain/chainSigningProfiles";
import type { SQLiteDatabase } from "expo-sqlite";
import {
  getAddress,
  keccak256,
  Transaction,
  verifyAuthorization,
  ZeroAddress,
} from "ethers";

import { canonicalizeEip155ChainId } from "../../domain/chain";
import {
  GENERIC_CONTRACT_CALL_PROFILE,
  LEGACY_TRANSACTION_MAX_BYTES,
  MAX_CONTRACT_CALL_DATA_BYTES,
  maximumStoredTransactionBytes,
} from "../../domain/contractCallLimits";
import { parseRpcReferenceBlock } from "../../domain/rpcEvidence";
import type { RpcReferenceBlock } from "../../ports/rpc";
import { outboundAddressTargets } from "../../domain/addressSafety";
import { hashOutboundTarget } from "../../domain/outboundTargetMemory";
import { rememberSubmittedOutboundTargetInTransaction } from "./outboundTargetMemory";

export const MAX_TRANSACTION_OPERATIONS = 1_000;
export const MAX_RAW_TRANSACTION_BYTES = LEGACY_TRANSACTION_MAX_BYTES;
const MAX_RESERVED_OUTBOX_HEX_CHARS = 8 * 1024 * 1024;
// Allow for both signatures that can grow a type-4 envelope.
const SIGNATURE_HEX_RESERVATION = 320;
export const NATIVE_TRANSFER_TRANSACTION_PROFILE =
  "native-transfer-type2-v1" as const;
export const CONTRACT_CALL_TRANSACTION_PROFILE = GENERIC_CONTRACT_CALL_PROFILE;
/** Fixed-catalog Earn calls are never recorded as arbitrary contract calls. */
export const EARN_WORKFLOW_TRANSACTION_PROFILE =
  "earn-workflow-contract-call-type2-v1" as const;
export const ERC20_TRANSFER_TRANSACTION_PROFILE =
  "erc20-transfer-type2-v1" as const;
export const EIP7702_REVOCATION_TRANSACTION_PROFILE =
  "eip7702-self-revocation-type4-v1" as const;
/** New reviews trim the oldest safe terminal rows toward this bounded total. */
export const TRANSACTION_OPERATION_RETENTION_TARGET = 900;
/** RESTRICT-bound Earn steps are bounded to 128 workflows × 3 calls. */
const MAX_PROTECTED_EARN_OPERATION_IDS = 384;
/** Sweep has at most 128 parents and four immutable outbox associations each. */
const MAX_PROTECTED_SWEEP_OPERATION_IDS = 512;
/** One replacement lineage protects the exact original txop, at most 64 total. */
const MAX_PROTECTED_REPLACEMENT_OPERATION_IDS = 64;
/** All independently bounded associations must fit below the outbox capacity. */
const MAX_PROTECTED_TRANSACTION_OPERATION_IDS =
  MAX_PROTECTED_EARN_OPERATION_IDS +
  MAX_PROTECTED_SWEEP_OPERATION_IDS +
  MAX_PROTECTED_REPLACEMENT_OPERATION_IDS;

export class TransactionOperationCapacityError extends Error {
  constructor() {
    super("Transaction operation capacity reached");
    this.name = "TransactionOperationCapacityError";
  }
}

export type TransactionOperationProfile =
  | typeof NATIVE_TRANSFER_TRANSACTION_PROFILE
  | typeof CONTRACT_CALL_TRANSACTION_PROFILE
  | typeof EARN_WORKFLOW_TRANSACTION_PROFILE
  | typeof ERC20_TRANSFER_TRANSACTION_PROFILE
  | typeof EIP7702_REVOCATION_TRANSACTION_PROFILE;

export type UnsignedTransactionPayload = `0x02${string}` | `0x04${string}`;
export type SignedTransactionPayload = `0x02${string}` | `0x04${string}`;

export type TransactionOperationState =
  | "reviewing"
  | "interrupted"
  | "signed"
  | "submitting"
  | "submission-uncertain"
  | "submitted";

export interface TransactionOperation {
  readonly operationId: `txop:${string}`;
  readonly profile: TransactionOperationProfile;
  readonly chainId: `eip155:${string}`;
  readonly configFingerprint: `0x${string}`;
  readonly preflightFingerprint: `0x${string}`;
  readonly rpcReference?: RpcReferenceBlock;
  readonly signerId: `local:${string}:${string}`;
  readonly signerAddress: string;
  readonly unsignedTransaction: UnsignedTransactionPayload;
  readonly state: TransactionOperationState;
  readonly rawTransaction: SignedTransactionPayload | null;
  readonly hash: `0x${string}` | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

/** Legacy rows use the trusted reference for their existing chain identity. */
export function transactionRpcReference(
  operation: Readonly<{ chainId: string; rpcReference?: RpcReferenceBlock }>,
): RpcReferenceBlock | undefined {
  return (
    operation.rpcReference ??
    signingProfileReference(chainSigningProfile(operation.chainId))
  );
}

export interface TransactionOperationRow {
  readonly operation_id: unknown;
  readonly profile: unknown;
  readonly chain_id: unknown;
  readonly config_fingerprint: unknown;
  readonly preflight_fingerprint: unknown;
  readonly rpc_reference?: unknown;
  readonly signer_id: unknown;
  readonly signer_address: unknown;
  readonly unsigned_transaction: unknown;
  readonly state: unknown;
  readonly raw_transaction: unknown;
  readonly hash: unknown;
  readonly created_at: unknown;
  readonly updated_at: unknown;
}

export interface BeginTransactionReviewInput {
  readonly operationId: string;
  readonly profile: TransactionOperationProfile;
  readonly chainId: string;
  readonly configFingerprint: string;
  readonly preflightFingerprint: string;
  readonly signerId: string;
  readonly signerAddress: string;
  readonly unsignedTransaction: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface RecordSignedTransactionInput {
  readonly operationId: string;
  readonly expectedUpdatedAt: number;
  readonly rawTransaction: string;
  readonly hash: string;
  readonly updatedAt: number;
}

export interface TransactionOperationTransitionInput {
  readonly operationId: string;
  readonly expectedUpdatedAt: number;
  readonly updatedAt: number;
}

export interface BeginTransactionSubmissionInput extends TransactionOperationTransitionInput {
  readonly expectedState: "signed" | "submission-uncertain";
}

const OPERATION_ID = /^txop:[0-9a-f]{32}$/;
const FINGERPRINT = /^0x[0-9a-f]{64}$/;
const SIGNER_ID = /^local:([0-9a-f]{32}):(0x[0-9a-f]{40})$/;
const TYPE_2_TRANSACTION = /^0x02(?:[0-9a-f]{2})+$/;
const TYPE_4_TRANSACTION = /^0x04(?:[0-9a-f]{2})+$/;
const SECP256K1_HALF_ORDER =
  0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0n;
const MAX_NATIVE_TRANSFER_GAS_LIMIT = 12_500_000n;
const MAX_NATIVE_TRANSFER_FEE_PER_GAS = 9_999_000_000_000n;
const MAX_EARN_CALL_DATA_BYTES = 768;
const ERC20_TRANSFER_DATA =
  /^0xa9059cbb000000000000000000000000(?!0000000000000000000000000000000000000000)[0-9a-f]{40}[0-9a-f]{64}$/;
const ETHEREUM_EXECUTION_CHAINS = new Set(["eip155:1", "eip155:11155111"]);
const signingOperations: Partial<
  Record<TransactionOperationProfile, ChainSigningOperation>
> = {
  [NATIVE_TRANSFER_TRANSACTION_PROFILE]: "native-transfer",
  [CONTRACT_CALL_TRANSACTION_PROFILE]: "contract-call",
  [ERC20_TRANSFER_TRANSACTION_PROFILE]: "erc20-transfer",
};
/**
 * The fixed-catalog Earn profile has its own admission rail.  This must not
 * become a general expansion of contract-call, transfer, or revocation
 * authority on Base or Katana.
 */
const EARN_WORKFLOW_EXECUTION_CHAINS = new Set([
  "eip155:1",
  "eip155:8453",
  "eip155:747474",
]);
const SIGNED_STATES = new Set<TransactionOperationState>([
  "signed",
  "submitting",
  "submission-uncertain",
  "submitted",
]);
const STATES = new Set<TransactionOperationState>([
  "reviewing",
  "interrupted",
  ...SIGNED_STATES,
]);

function invalid(message: string): never {
  throw new Error(`Invalid transaction operation: ${message}`);
}

function canonicalizeOperationId(value: unknown): `txop:${string}` {
  if (
    typeof value !== "string" ||
    value.length !== 37 ||
    !OPERATION_ID.test(value)
  ) {
    invalid("operation id");
  }
  return value as `txop:${string}`;
}

function canonicalizeFingerprint(value: unknown, label: string): `0x${string}` {
  if (
    typeof value !== "string" ||
    value.length !== 66 ||
    !FINGERPRINT.test(value)
  )
    invalid(label);
  return value as `0x${string}`;
}

function canonicalizeSigner(
  candidateId: unknown,
  candidateAddress: unknown,
): {
  readonly id: `local:${string}:${string}`;
  readonly address: string;
} {
  if (typeof candidateId !== "string" || typeof candidateAddress !== "string") {
    invalid("signer");
  }
  if (candidateId.length !== 81 || candidateAddress.length !== 42) {
    invalid("signer");
  }
  const match = SIGNER_ID.exec(candidateId);
  let address: string;
  try {
    address = getAddress(candidateAddress);
  } catch {
    invalid("signer address");
  }
  if (
    !match?.[2] ||
    address !== candidateAddress ||
    match[2] !== address.toLowerCase()
  ) {
    invalid("signer identity");
  }
  return {
    id: candidateId as `local:${string}:${string}`,
    address,
  };
}

function canonicalizeProfile(value: unknown): TransactionOperationProfile {
  if (
    value !== NATIVE_TRANSFER_TRANSACTION_PROFILE &&
    value !== CONTRACT_CALL_TRANSACTION_PROFILE &&
    value !== EARN_WORKFLOW_TRANSACTION_PROFILE &&
    value !== ERC20_TRANSFER_TRANSACTION_PROFILE &&
    value !== EIP7702_REVOCATION_TRANSACTION_PROFILE
  ) {
    invalid("profile");
  }
  return value;
}

function canonicalizeTime(value: unknown, label: string): number {
  if (!Number.isSafeInteger(value) || (value as number) <= 0) invalid(label);
  return value as number;
}

function canonicalizeState(value: unknown): TransactionOperationState {
  if (
    typeof value !== "string" ||
    !STATES.has(value as TransactionOperationState)
  ) {
    invalid("state");
  }
  return value as TransactionOperationState;
}

function canonicalizeUnsignedTransaction(
  candidate: unknown,
  chainId: `eip155:${string}`,
  profile: TransactionOperationProfile,
  signerAddress: string,
): UnsignedTransactionPayload {
  const expectedType =
    profile === EIP7702_REVOCATION_TRANSACTION_PROFILE ? 4 : 2;
  const expectedPattern =
    expectedType === 4 ? TYPE_4_TRANSACTION : TYPE_2_TRANSACTION;
  if (
    typeof candidate !== "string" ||
    candidate.length < 6 ||
    candidate.length > maximumStoredTransactionBytes(profile) * 2 + 2 ||
    candidate.length % 2 !== 0 ||
    !expectedPattern.test(candidate)
  ) {
    invalid("unsigned transaction");
  }
  let transaction: Transaction;
  try {
    transaction = Transaction.from(candidate);
  } catch {
    invalid("unsigned transaction");
  }
  if (
    transaction.type !== expectedType ||
    transaction.signature !== null ||
    transaction.chainId !== BigInt(chainId.slice("eip155:".length)) ||
    !Number.isSafeInteger(transaction.nonce) ||
    transaction.nonce < 0 ||
    (transaction.to === null &&
      (profile !== CONTRACT_CALL_TRANSACTION_PROFILE ||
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
    transaction.unsignedSerialized !== candidate
  ) {
    invalid("unsigned transaction authority");
  }
  // Decode the durable public record independently of the current signing registry.
  // Only a new review needs live admission. Signed recovery must survive profile updates.
  if (
    profile === EARN_WORKFLOW_TRANSACTION_PROFILE
      ? !EARN_WORKFLOW_EXECUTION_CHAINS.has(chainId)
      : signingOperations[profile] === undefined &&
        !ETHEREUM_EXECUTION_CHAINS.has(chainId)
  )
    invalid("unsupported transaction chain");
  if (
    (profile === NATIVE_TRANSFER_TRANSACTION_PROFILE &&
      transaction.data !== "0x") ||
    (profile === CONTRACT_CALL_TRANSACTION_PROFILE &&
      (transaction.data.length > MAX_CONTRACT_CALL_DATA_BYTES * 2 + 2 ||
        transaction.data.length % 2 !== 0)) ||
    (profile === EARN_WORKFLOW_TRANSACTION_PROFILE &&
      transaction.data.length > MAX_EARN_CALL_DATA_BYTES * 2 + 2) ||
    (profile === ERC20_TRANSFER_TRANSACTION_PROFILE &&
      (transaction.value !== 0n ||
        !ERC20_TRANSFER_DATA.test(transaction.data))) ||
    (profile === EIP7702_REVOCATION_TRANSACTION_PROFILE &&
      !isRevocationTemplate(transaction, signerAddress))
  ) {
    invalid("unsigned transaction profile");
  }
  return candidate as UnsignedTransactionPayload;
}

function isRevocationTemplate(
  transaction: Transaction,
  signerAddress: string,
): boolean {
  const auth = transaction.authorizationList?.[0];
  return (
    transaction.to === signerAddress &&
    transaction.value === 0n &&
    transaction.data === "0x" &&
    transaction.gasLimit >= 46_000n &&
    transaction.accessList?.length === 0 &&
    transaction.authorizationList?.length === 1 &&
    auth?.address === ZeroAddress &&
    auth.chainId === transaction.chainId &&
    auth.nonce === BigInt(transaction.nonce) + 1n &&
    auth.signature.yParity === 0 &&
    BigInt(auth.signature.r) === 1n &&
    BigInt(auth.signature._s) === 1n
  );
}

function canonicalizeSignedPayload(
  rawCandidate: unknown,
  hashCandidate: unknown,
  unsignedTransaction: UnsignedTransactionPayload,
  chainId: `eip155:${string}`,
  signerAddress: string,
  profile: TransactionOperationProfile,
): {
  readonly rawTransaction: SignedTransactionPayload;
  readonly hash: `0x${string}`;
} {
  if (
    typeof rawCandidate !== "string" ||
    rawCandidate.length < 6 ||
    rawCandidate.length > maximumStoredTransactionBytes(profile) * 2 + 2 ||
    rawCandidate.length % 2 !== 0 ||
    !(
      profile === EIP7702_REVOCATION_TRANSACTION_PROFILE
        ? TYPE_4_TRANSACTION
        : TYPE_2_TRANSACTION
    ).test(rawCandidate)
  ) {
    invalid("raw transaction");
  }
  if (
    typeof hashCandidate !== "string" ||
    hashCandidate.length !== 66 ||
    !FINGERPRINT.test(hashCandidate)
  ) {
    invalid("transaction hash");
  }
  let transaction: Transaction;
  try {
    transaction = Transaction.from(rawCandidate);
  } catch {
    invalid("raw transaction");
  }
  let authorityValid = false;
  try {
    const signature = transaction.signature;
    authorityValid =
      transaction.type ===
        (profile === EIP7702_REVOCATION_TRANSACTION_PROFILE ? 4 : 2) &&
      signature !== null &&
      transaction.isValid() &&
      BigInt(signature.r) !== 0n &&
      BigInt(signature._s) !== 0n &&
      BigInt(signature._s) <= SECP256K1_HALF_ORDER &&
      transaction.serialized === rawCandidate &&
      (profile === EIP7702_REVOCATION_TRANSACTION_PROFILE
        ? signedRevocationMatchesTemplate(
            transaction,
            Transaction.from(unsignedTransaction),
            signerAddress,
          )
        : transaction.unsignedSerialized === unsignedTransaction) &&
      transaction.chainId === BigInt(chainId.slice("eip155:".length)) &&
      transaction.from === signerAddress &&
      transaction.hash === hashCandidate &&
      keccak256(rawCandidate) === hashCandidate;
  } catch {
    invalid("signed transaction authority");
  }
  if (!authorityValid) {
    invalid("signed transaction authority");
  }
  return {
    rawTransaction: rawCandidate as SignedTransactionPayload,
    hash: hashCandidate as `0x${string}`,
  };
}

function signedRevocationMatchesTemplate(
  transaction: Transaction,
  template: Transaction,
  signerAddress: string,
): boolean {
  const auth = transaction.authorizationList?.[0];
  const expected = template.authorizationList?.[0];
  if (!auth || !expected) return false;
  let recovered: string;
  try {
    recovered = verifyAuthorization(
      { address: auth.address, chainId: auth.chainId, nonce: auth.nonce },
      auth.signature,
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
    auth.address === ZeroAddress &&
    auth.chainId === expected.chainId &&
    auth.nonce === expected.nonce &&
    BigInt(auth.signature.r) !== 0n &&
    BigInt(auth.signature._s) !== 0n &&
    BigInt(auth.signature._s) <= SECP256K1_HALF_ORDER &&
    recovered === signerAddress
  );
}

export function revalidateTransactionOperation(
  candidate: TransactionOperation | TransactionOperationRow,
): TransactionOperation {
  const isRow = Object.hasOwn(candidate, "operation_id");
  const value = candidate as TransactionOperation & TransactionOperationRow;
  const operationId = canonicalizeOperationId(
    isRow ? value.operation_id : value.operationId,
  );
  const profile = canonicalizeProfile(value.profile);
  const chainId = canonicalizeEip155ChainId(
    isRow ? value.chain_id : value.chainId,
  );
  const configFingerprint = canonicalizeFingerprint(
    isRow ? value.config_fingerprint : value.configFingerprint,
    "config fingerprint",
  );
  const preflightFingerprint = canonicalizeFingerprint(
    isRow ? value.preflight_fingerprint : value.preflightFingerprint,
    "preflight fingerprint",
  );
  const storedReference = value.rpc_reference;
  let rpcReference: RpcReferenceBlock | undefined;
  if (isRow && storedReference != null) {
    if (typeof storedReference !== "string" || storedReference.length > 85) {
      invalid("RPC reference block");
    }
    const [number, hash, extra] = storedReference.split(":");
    if (extra !== undefined) invalid("RPC reference block");
    rpcReference = parseRpcReferenceBlock(number, hash);
  } else if (!isRow && value.rpcReference !== undefined) {
    rpcReference = parseRpcReferenceBlock(
      value.rpcReference.number,
      value.rpcReference.hash,
    );
  }
  const signer = canonicalizeSigner(
    isRow ? value.signer_id : value.signerId,
    isRow ? value.signer_address : value.signerAddress,
  );
  const unsignedTransaction = canonicalizeUnsignedTransaction(
    isRow ? value.unsigned_transaction : value.unsignedTransaction,
    chainId,
    profile,
    signer.address,
  );
  const state = canonicalizeState(value.state);
  const rawCandidate = isRow ? value.raw_transaction : value.rawTransaction;
  const hashCandidate = value.hash;
  const createdAt = canonicalizeTime(
    isRow ? value.created_at : value.createdAt,
    "creation time",
  );
  const updatedAt = canonicalizeTime(
    isRow ? value.updated_at : value.updatedAt,
    "update time",
  );
  if (updatedAt < createdAt) invalid("update time precedes creation");

  let rawTransaction: SignedTransactionPayload | null = null;
  let hash: `0x${string}` | null = null;
  if (SIGNED_STATES.has(state)) {
    const payload = canonicalizeSignedPayload(
      rawCandidate,
      hashCandidate,
      unsignedTransaction,
      chainId,
      signer.address,
      profile,
    );
    rawTransaction = payload.rawTransaction;
    hash = payload.hash;
  } else if (rawCandidate !== null || hashCandidate !== null) {
    invalid("unsigned state contains a signed payload");
  }

  return Object.freeze({
    operationId,
    profile,
    chainId,
    configFingerprint,
    preflightFingerprint,
    ...(rpcReference ? { rpcReference } : {}),
    signerId: signer.id,
    signerAddress: signer.address,
    unsignedTransaction,
    state,
    rawTransaction,
    hash,
    createdAt,
    updatedAt,
  });
}

function operationEquals(
  left: TransactionOperation,
  right: TransactionOperation,
  allowLegacyReference = false,
) {
  return (
    left.operationId === right.operationId &&
    left.profile === right.profile &&
    left.chainId === right.chainId &&
    left.configFingerprint === right.configFingerprint &&
    left.preflightFingerprint === right.preflightFingerprint &&
    ((allowLegacyReference && !left.rpcReference) ||
      (left.rpcReference?.number === right.rpcReference?.number &&
        left.rpcReference?.hash === right.rpcReference?.hash)) &&
    left.signerId === right.signerId &&
    left.signerAddress === right.signerAddress &&
    left.unsignedTransaction === right.unsignedTransaction &&
    left.state === right.state &&
    left.rawTransaction === right.rawTransaction &&
    left.hash === right.hash &&
    left.createdAt === right.createdAt &&
    left.updatedAt === right.updatedAt
  );
}

async function listInTransaction(
  database: SQLiteDatabase,
): Promise<readonly TransactionOperation[]> {
  await requireOutboxSizeWithinBudget(database);
  const rows = await database.getAllAsync<TransactionOperationRow>(
    `SELECT operation_id, profile, chain_id, config_fingerprint, preflight_fingerprint,
            signer_id, signer_address, unsigned_transaction, state,
            raw_transaction, hash,
            created_at, updated_at, rpc_reference
     FROM transaction_operations
     ORDER BY created_at ASC, operation_id ASC
     LIMIT ${MAX_TRANSACTION_OPERATIONS + 1}`,
  );
  if (rows.length > MAX_TRANSACTION_OPERATIONS) {
    throw new Error("Transaction operation capacity exceeded");
  }
  const seen = new Set<string>();
  const operations = rows.map((row) => {
    const operation = revalidateTransactionOperation(row);
    if (seen.has(operation.operationId)) {
      throw new Error("Duplicate transaction operation identity");
    }
    seen.add(operation.operationId);
    return operation;
  });
  return Object.freeze(operations);
}

/** The Activity and retention readers materialize the full outbox. */
export async function requireOutboxSizeWithinBudget(
  database: SQLiteDatabase,
  unsignedTransaction?: string,
): Promise<void> {
  const row = await database.getFirstAsync<{ readonly reserved: number }>(
    `SELECT coalesce(sum(length(unsigned_transaction) + max(
       coalesce(length(raw_transaction), 0),
       length(unsigned_transaction) + ${SIGNATURE_HEX_RESERVATION}
     )), 0) AS reserved FROM transaction_operations`,
  );
  const proposed =
    unsignedTransaction === undefined
      ? 0
      : unsignedTransaction.length * 2 + SIGNATURE_HEX_RESERVATION;
  if (
    !row ||
    !Number.isSafeInteger(row.reserved) ||
    row.reserved + proposed > MAX_RESERVED_OUTBOX_HEX_CHARS
  )
    throw new Error("Transaction operation size capacity exceeded");
}

export async function listTransactionOperations(
  database: SQLiteDatabase,
): Promise<readonly TransactionOperation[]> {
  let operations: readonly TransactionOperation[] | undefined;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    operations = await listInTransaction(transaction);
  });
  if (!operations) throw new Error("Unable to read transaction operations");
  return operations;
}

const MAX_RECENT_OUTBOUND_DESTINATIONS = 128;

/** Search the bounded outbox for distinct destinations still present in history. */
export async function readRecentSubmittedAddresses(
  transaction: SQLiteDatabase,
  signerId: string,
  cutoff: number,
  now: number,
  historyKeys: ReadonlySet<string>,
): Promise<ReadonlySet<string>> {
  await requireOutboxSizeWithinBudget(transaction);
  const rows = await transaction.getAllAsync<TransactionOperationRow>(
    `SELECT operation_id, profile, chain_id, config_fingerprint, preflight_fingerprint,
            signer_id, signer_address, unsigned_transaction, state,
            raw_transaction, hash, created_at, updated_at, rpc_reference
     FROM transaction_operations
     WHERE signer_id = $signerId AND state = 'submitted'
       AND updated_at BETWEEN $cutoff AND $now
       AND profile IN ('native-transfer-type2-v1', 'erc20-transfer-type2-v1',
                       'single-contract-call-type2-v1')
     ORDER BY updated_at DESC, operation_id ASC
     LIMIT ${MAX_TRANSACTION_OPERATIONS + 1}`,
    { $signerId: signerId, $cutoff: cutoff, $now: now },
  );
  if (rows.length > MAX_TRANSACTION_OPERATIONS) {
    throw new Error("Transaction operation capacity exceeded");
  }
  const addresses = new Set<string>();
  for (const row of rows) {
    const profile = canonicalizeProfile(row.profile);
    const chainId = canonicalizeEip155ChainId(row.chain_id);
    const unsigned = row.unsigned_transaction;
    if (
      typeof unsigned !== "string" ||
      unsigned.length > maximumStoredTransactionBytes(profile) * 2 + 2
    )
      invalid("unsigned transaction");
    const { to, data, value } = Transaction.from(unsigned);
    const newTargets = outboundAddressTargets(to, data, value).filter(
      (address) =>
        !addresses.has(address) &&
        historyKeys.has(`${chainId}:${profile}:${hashOutboundTarget(address)}`),
    );
    if (newTargets.length === 0) continue;

    // Recover the signer only for a row that can contribute a new candidate.
    revalidateTransactionOperation(row);
    for (const address of newTargets) {
      addresses.add(address);
      if (addresses.size === MAX_RECENT_OUTBOUND_DESTINATIONS) return addresses;
    }
  }
  return addresses;
}

export async function readTransactionOperation(
  database: SQLiteDatabase,
  candidateId: string,
): Promise<TransactionOperation | null> {
  let operation: TransactionOperation | null | undefined;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    operation = await readTransactionOperationInTransaction(
      transaction,
      candidateId,
    );
  });
  if (operation === undefined) {
    throw new Error("Unable to read transaction operation");
  }
  return operation;
}

/** Point-read one fully validated observation; execution keeps its full-store checks. */
export async function readTransactionOperationForObservation(
  database: SQLiteDatabase,
  candidateId: string,
): Promise<TransactionOperation | null> {
  const operationId = canonicalizeOperationId(candidateId);
  const row = await database.getFirstAsync<TransactionOperationRow>(
    `SELECT operation_id, profile, chain_id, config_fingerprint, preflight_fingerprint,
            signer_id, signer_address, unsigned_transaction, state,
            raw_transaction, hash, created_at, updated_at, rpc_reference
     FROM transaction_operations WHERE operation_id = $operationId`,
    { $operationId: operationId },
  );
  return row ? revalidateTransactionOperation(row) : null;
}

/** Reads one fully validated operation through an already-exclusive transaction. */
export async function readTransactionOperationInTransaction(
  database: SQLiteDatabase,
  candidateId: string,
): Promise<TransactionOperation | null> {
  const operationId = canonicalizeOperationId(candidateId);
  const operations = await listInTransaction(database);
  return (
    operations.find((operation) => operation.operationId === operationId) ??
    null
  );
}

function parameters(operation: TransactionOperation) {
  return {
    $operationId: operation.operationId,
    $profile: operation.profile,
    $chainId: operation.chainId,
    $configFingerprint: operation.configFingerprint,
    $preflightFingerprint: operation.preflightFingerprint,
    $rpcReference: operation.rpcReference
      ? `${operation.rpcReference.number}:${operation.rpcReference.hash}`
      : null,
    $signerId: operation.signerId,
    $signerAddress: operation.signerAddress,
    $unsignedTransaction: operation.unsignedTransaction,
    $state: operation.state,
    $rawTransaction: operation.rawTransaction,
    $hash: operation.hash,
    $createdAt: operation.createdAt,
    $updatedAt: operation.updatedAt,
  };
}

function compareRetentionAge(
  left: TransactionOperation,
  right: TransactionOperation,
): number {
  return (
    left.updatedAt - right.updatedAt ||
    left.createdAt - right.createdAt ||
    (left.operationId < right.operationId
      ? -1
      : left.operationId > right.operationId
        ? 1
        : 0)
  );
}

async function boundedProtectedOperationIds(
  database: SQLiteDatabase,
  input: Readonly<{
    readonly query: string;
    readonly maximum: number;
    readonly label: string;
  }>,
): Promise<ReadonlySet<string>> {
  const rows = await database.getAllAsync<{ readonly operation_id: unknown }>(
    input.query,
  );
  if (rows.length > input.maximum) {
    throw new Error(`${input.label} association capacity is corrupt`);
  }
  const ids = new Set<string>();
  for (const row of rows) {
    if (
      typeof row.operation_id !== "string" ||
      !OPERATION_ID.test(row.operation_id)
    ) {
      throw new Error(`${input.label} operation association is corrupt`);
    }
    ids.add(row.operation_id);
  }
  return ids;
}

/**
 * These parent references all use ON DELETE RESTRICT. Shared outbox retention
 * therefore excludes them before it selects terminal rows; their dedicated
 * repositories own the explicit, semantically safe association cleanup.
 */
async function protectedTransactionOperationIds(
  database: SQLiteDatabase,
): Promise<ReadonlySet<string>> {
  const earn = await boundedProtectedOperationIds(database, {
    query: `SELECT operation_id FROM earn_workflow_steps
              LIMIT ${MAX_PROTECTED_EARN_OPERATION_IDS + 1}`,
    maximum: MAX_PROTECTED_EARN_OPERATION_IDS,
    label: "Earn workflow",
  });
  const sweep = await boundedProtectedOperationIds(database, {
    query: `SELECT transaction_operation_id AS operation_id
              FROM sweep_operation_calls
             LIMIT ${MAX_PROTECTED_SWEEP_OPERATION_IDS + 1}`,
    maximum: MAX_PROTECTED_SWEEP_OPERATION_IDS,
    label: "Sweep",
  });
  const replacement = await boundedProtectedOperationIds(database, {
    query: `SELECT original_operation_id AS operation_id
              FROM transaction_replacement_lineages
             LIMIT ${MAX_PROTECTED_REPLACEMENT_OPERATION_IDS + 1}`,
    maximum: MAX_PROTECTED_REPLACEMENT_OPERATION_IDS,
    label: "Transaction replacement",
  });
  const protectedIds = new Set<string>([...earn, ...sweep, ...replacement]);
  if (protectedIds.size > MAX_PROTECTED_TRANSACTION_OPERATION_IDS) {
    throw new Error("Transaction operation association capacity is corrupt");
  }
  return protectedIds;
}

/**
 * Replacement owns its terminal lineage cleanup, but transaction-operation
 * retention owns the moment that an otherwise-safe source parent may be
 * deleted. A dynamic import avoids a static repository cycle: replacement
 * already depends on this outbox for source-row validation.
 */
async function releaseTerminalReplacementLineagesForOutboxRetention(
  database: SQLiteDatabase,
  maximumRemovals: number,
): Promise<void> {
  if (!Number.isSafeInteger(maximumRemovals) || maximumRemovals < 1) {
    throw new Error("Invalid transaction operation retention release count");
  }
  const { pruneTerminalTransactionReplacementLineagesInTransaction } =
    await import("./transactionReplacement");
  await pruneTerminalTransactionReplacementLineagesInTransaction(
    database,
    Math.min(maximumRemovals, MAX_PROTECTED_REPLACEMENT_OPERATION_IDS),
  );
}

async function pruneForNewReview(
  database: SQLiteDatabase,
  operations: readonly TransactionOperation[],
  newReviewCreatedAt: number,
): Promise<readonly TransactionOperation[]> {
  if (operations.length < TRANSACTION_OPERATION_RETENTION_TARGET) {
    return operations;
  }
  const requested =
    operations.length - TRANSACTION_OPERATION_RETENTION_TARGET + 1;
  // Release at most the exact number of old sources needed for this review.
  // Replacement history is independently meaningful and must not be swept
  // wholesale merely because the common outbox is at its retention target.
  await releaseTerminalReplacementLineagesForOutboxRetention(
    database,
    requested,
  );
  operations = await listInTransaction(database);
  if (operations.length < TRANSACTION_OPERATION_RETENTION_TARGET) {
    return operations;
  }
  const protectedIds = await protectedTransactionOperationIds(database);
  const prunable = operations
    .filter(
      (operation) =>
        !protectedIds.has(operation.operationId) &&
        (operation.state === "interrupted" ||
          operation.state === "submitted") &&
        operation.updatedAt < newReviewCreatedAt,
    )
    .sort(compareRetentionAge)
    .slice(0, requested);
  for (const operation of prunable) {
    const result = await database.runAsync(
      `DELETE FROM transaction_operations
       WHERE operation_id = $operationId AND state = $state
         AND updated_at = $updatedAt`,
      {
        $operationId: operation.operationId,
        $state: operation.state,
        $updatedAt: operation.updatedAt,
      },
    );
    if (result.changes !== 1) {
      throw new Error("Transaction operation changed during retention pruning");
    }
  }
  if (prunable.length === 0) return operations;
  const retained = await listInTransaction(database);
  if (
    prunable.some((removed) =>
      retained.some(
        (operation) => operation.operationId === removed.operationId,
      ),
    )
  ) {
    throw new Error("Transaction operation retention pruning was incomplete");
  }
  return retained;
}

export async function beginTransactionReviewInTransaction(
  database: SQLiteDatabase,
  input: BeginTransactionReviewInput,
): Promise<TransactionOperation> {
  const operation = signingOperations[input.profile];
  const profile = chainSigningProfile(input.chainId, operation);
  if (operation && !profile) invalid("unsupported transaction chain");
  const candidate = revalidateTransactionOperation({
    operationId: input.operationId,
    profile: input.profile,
    chainId: input.chainId,
    configFingerprint: input.configFingerprint,
    preflightFingerprint: input.preflightFingerprint,
    rpcReference: signingProfileReference(profile),
    signerId: input.signerId,
    signerAddress: input.signerAddress,
    unsignedTransaction: input.unsignedTransaction,
    state: "reviewing",
    rawTransaction: null,
    hash: null,
    createdAt: input.createdAt,
    updatedAt: input.updatedAt,
  } as TransactionOperation);
  let operations = await listInTransaction(database);
  const existing = operations.find(
    (operation) => operation.operationId === candidate.operationId,
  );
  if (existing) {
    if (!operationEquals(existing, candidate, true)) {
      throw new Error("Transaction operation identity already exists");
    }
    return existing;
  }
  operations = await pruneForNewReview(
    database,
    operations,
    candidate.createdAt,
  );
  if (operations.length >= MAX_TRANSACTION_OPERATIONS) {
    throw new TransactionOperationCapacityError();
  }
  await requireOutboxSizeWithinBudget(database, candidate.unsignedTransaction);
  const result = await database.runAsync(
    `INSERT INTO transaction_operations (
         operation_id, profile, chain_id, config_fingerprint, preflight_fingerprint,
         signer_id, signer_address, unsigned_transaction, state,
         raw_transaction, hash,
         created_at, updated_at, rpc_reference
       ) VALUES (
         $operationId, $profile, $chainId, $configFingerprint, $preflightFingerprint,
         $signerId, $signerAddress, $unsignedTransaction, $state,
         $rawTransaction, $hash,
         $createdAt, $updatedAt, $rpcReference
       )`,
    parameters(candidate),
  );
  if (result.changes !== 1)
    throw new Error("Transaction review was not recorded");
  const after = await listInTransaction(database);
  const persisted = after.find(
    (operation) => operation.operationId === candidate.operationId,
  );
  if (!persisted || !operationEquals(persisted, candidate)) {
    throw new Error("Persisted transaction review verification failed");
  }
  return persisted;
}

export async function beginTransactionReview(
  database: SQLiteDatabase,
  input: BeginTransactionReviewInput,
): Promise<TransactionOperation> {
  let persisted: TransactionOperation | undefined;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    persisted = await beginTransactionReviewInTransaction(transaction, input);
  });
  if (!persisted) throw new Error("Transaction review was not persisted");
  return persisted;
}

/**
 * Atomically retires one unchanged reviewing source and records its distinct
 * fee-edited successor.  The source carries no signed payload, so this is the
 * only permitted source mutation: a truthful terminal interruption marker.
 * If successor admission fails, the enclosing SQLite transaction rolls the
 * source transition back as well.
 */
export async function consumeTransactionReviewForFeeEdit(
  database: SQLiteDatabase,
  input: Readonly<{
    readonly source: TransactionOperation;
    readonly sourceUpdatedAt: number;
    readonly successor: BeginTransactionReviewInput;
  }>,
): Promise<
  Readonly<{
    source: TransactionOperation;
    successor: TransactionOperation;
  }>
> {
  const expectedSource = revalidateTransactionOperation(input.source);
  if (expectedSource.state !== "reviewing") {
    throw new Error("Fee-edit source is not reviewing");
  }
  let persisted:
    | Readonly<{
        source: TransactionOperation;
        successor: TransactionOperation;
      }>
    | undefined;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const current = await readTransactionOperationInTransaction(
      transaction,
      expectedSource.operationId,
    );
    if (!current || !operationEquals(current, expectedSource)) {
      throw new Error("Fee-edit source changed since it was reviewed");
    }
    const source = await transitionInTransaction(
      transaction,
      expectedSource.operationId,
      "reviewing",
      "interrupted",
      expectedSource.updatedAt,
      input.sourceUpdatedAt,
    );
    const successor = await beginTransactionReviewInTransaction(
      transaction,
      input.successor,
    );
    persisted = Object.freeze({ source, successor });
  });
  if (!persisted) throw new Error("Fee-edit successor was not persisted");
  return persisted;
}

function canonicalizeTransitionTime(
  expectedCandidate: unknown,
  updatedCandidate: unknown,
): { readonly expectedUpdatedAt: number; readonly updatedAt: number } {
  const expectedUpdatedAt = canonicalizeTime(
    expectedCandidate,
    "expected update time",
  );
  const updatedAt = canonicalizeTime(updatedCandidate, "update time");
  if (updatedAt <= expectedUpdatedAt) invalid("update time must advance");
  return { expectedUpdatedAt, updatedAt };
}

async function transitionInTransaction(
  database: SQLiteDatabase,
  candidateId: string,
  expectedState: TransactionOperationState,
  nextState: TransactionOperationState,
  expectedCandidate: number,
  updatedCandidate: number,
): Promise<TransactionOperation> {
  const operationId = canonicalizeOperationId(candidateId);
  const { expectedUpdatedAt, updatedAt } = canonicalizeTransitionTime(
    expectedCandidate,
    updatedCandidate,
  );
  const operations = await listInTransaction(database);
  const existing = operations.find(
    (operation) => operation.operationId === operationId,
  );
  if (!existing) throw new Error("Transaction operation does not exist");
  if (
    existing.state !== expectedState ||
    existing.updatedAt !== expectedUpdatedAt
  ) {
    throw new Error("Transaction operation changed since it was loaded");
  }
  const candidate = revalidateTransactionOperation({
    ...existing,
    state: nextState,
    ...(nextState === "interrupted"
      ? { rawTransaction: null, hash: null }
      : {}),
    updatedAt,
  });
  const result = await database.runAsync(
    `UPDATE transaction_operations SET state = $nextState, updated_at = $updatedAt,
         raw_transaction = $rawTransaction, hash = $hash
       WHERE operation_id = $operationId AND state = $expectedState
         AND updated_at = $expectedUpdatedAt`,
    {
      $operationId: operationId,
      $expectedState: expectedState,
      $nextState: nextState,
      $rawTransaction: candidate.rawTransaction,
      $hash: candidate.hash,
      $expectedUpdatedAt: expectedUpdatedAt,
      $updatedAt: updatedAt,
    },
  );
  if (result.changes !== 1)
    throw new Error("Transaction operation was not updated");
  const after = await listInTransaction(database);
  const persisted = after.find(
    (operation) => operation.operationId === operationId,
  );
  if (!persisted || !operationEquals(persisted, candidate)) {
    throw new Error("Persisted transaction operation verification failed");
  }
  return persisted;
}

async function transition(
  database: SQLiteDatabase,
  candidateId: string,
  expectedState: TransactionOperationState,
  nextState: TransactionOperationState,
  expectedCandidate: number,
  updatedCandidate: number,
): Promise<TransactionOperation> {
  let historyAttempt: TransactionOperation | undefined;
  async function persist(recovering?: TransactionOperation) {
    let persisted: TransactionOperation | undefined;
    await database.withExclusiveTransactionAsync(async (transaction) => {
      if (recovering) {
        const current = await readTransactionOperationForObservation(
          transaction,
          candidateId,
        );
        if (current && operationEquals(current, recovering)) {
          persisted = current;
          return;
        }
        if (
          !current ||
          !operationEquals(current, {
            ...recovering,
            state: expectedState,
            updatedAt: expectedCandidate,
          })
        ) {
          throw new Error(
            "Transaction operation changed during submission settlement",
          );
        }
      }
      persisted = await transitionInTransaction(
        transaction,
        candidateId,
        expectedState,
        nextState,
        expectedCandidate,
        updatedCandidate,
      );
      if (recovering || nextState !== "submitted") return;
      const targets = submittedAddressTargets(persisted);
      if (targets.length === 0) return;

      // Order history writes with Clear Activity. Commit can fail after this callback returns.
      historyAttempt = persisted;
      for (const targetAddress of targets) {
        await rememberSubmittedOutboundTargetInTransaction(transaction, {
          accountId: persisted.signerId,
          chainId: persisted.chainId,
          profile: persisted.profile,
          targetAddress,
          submittedAtMs: persisted.updatedAt,
        });
      }
    });
    if (!persisted) throw new Error("Transaction operation was not persisted");
    return persisted;
  }

  try {
    return await persist();
  } catch (error) {
    if (!historyAttempt) throw error;
    return persist(historyAttempt);
  }
}

function submittedAddressTargets(
  operation: TransactionOperation,
): readonly string[] {
  if (
    operation.profile === EARN_WORKFLOW_TRANSACTION_PROFILE ||
    operation.profile === EIP7702_REVOCATION_TRANSACTION_PROFILE
  )
    return [];
  const { to, data, value } = Transaction.from(operation.unsignedTransaction);
  return outboundAddressTargets(to, data, value);
}

type RecoveryClock = () => number;

/**
 * Atomically removes every process-local outbox state that cannot survive a
 * restart. One clock sample advances all recovered rows together; when no row
 * needs recovery, the clock is not read and the database is not mutated.
 */
export async function recoverRestoredTransactionOperations(
  database: SQLiteDatabase,
  now: RecoveryClock = Date.now,
): Promise<readonly TransactionOperation[]> {
  let persisted: readonly TransactionOperation[] | undefined;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const operations = await listInTransaction(transaction);
    const recoverable = operations.filter(
      (operation) =>
        operation.state === "reviewing" || operation.state === "submitting",
    );
    if (recoverable.length === 0) {
      persisted = operations;
      return;
    }

    const latestUpdatedAt = recoverable.reduce(
      (latest, operation) => Math.max(latest, operation.updatedAt),
      0,
    );
    if (latestUpdatedAt >= Number.MAX_SAFE_INTEGER) {
      throw new Error("Transaction recovery time cannot advance safely");
    }
    const currentTime = canonicalizeTime(now(), "recovery time");
    const updatedAt = Math.max(currentTime, latestUpdatedAt + 1);
    if (!Number.isSafeInteger(updatedAt) || updatedAt <= latestUpdatedAt) {
      throw new Error("Transaction recovery time cannot advance safely");
    }

    const result = await transaction.runAsync(
      `UPDATE transaction_operations
       SET state = CASE state
         WHEN 'reviewing' THEN 'interrupted'
         WHEN 'submitting' THEN 'submission-uncertain'
       END,
       updated_at = $updatedAt
       WHERE state IN ('reviewing', 'submitting')`,
      { $updatedAt: updatedAt },
    );
    if (result.changes !== recoverable.length) {
      throw new Error("Transaction crash recovery was incomplete");
    }

    persisted = await listInTransaction(transaction);
    const expected = operations.map((operation) => {
      if (operation.state === "reviewing") {
        return revalidateTransactionOperation({
          ...operation,
          state: "interrupted",
          updatedAt,
        });
      }
      if (operation.state === "submitting") {
        return revalidateTransactionOperation({
          ...operation,
          state: "submission-uncertain",
          updatedAt,
        });
      }
      return operation;
    });
    if (
      persisted.length !== expected.length ||
      persisted.some(
        (operation, index) => !operationEquals(operation, expected[index]!),
      )
    ) {
      throw new Error(
        "Persisted transaction crash recovery verification failed",
      );
    }
  });
  if (!persisted)
    throw new Error("Transaction crash recovery did not complete");
  return persisted;
}

/** Irrevocably closes one live review after rejection, lifecycle loss, or error. */
export async function interruptTransactionReview(
  database: SQLiteDatabase,
  input: TransactionOperationTransitionInput,
): Promise<TransactionOperation> {
  return transition(
    database,
    input.operationId,
    "reviewing",
    "interrupted",
    input.expectedUpdatedAt,
    input.updatedAt,
  );
}

/** Retires bytes only while submission has never started. */
export async function discardUnsubmittedTransactionInTransaction(
  database: SQLiteDatabase,
  input: TransactionOperationTransitionInput,
): Promise<TransactionOperation> {
  return transitionInTransaction(
    database,
    input.operationId,
    "signed",
    "interrupted",
    input.expectedUpdatedAt,
    input.updatedAt,
  );
}

export async function recordSignedTransaction(
  database: SQLiteDatabase,
  input: RecordSignedTransactionInput,
): Promise<TransactionOperation> {
  const operationId = canonicalizeOperationId(input.operationId);
  const { expectedUpdatedAt, updatedAt } = canonicalizeTransitionTime(
    input.expectedUpdatedAt,
    input.updatedAt,
  );
  let persisted: TransactionOperation | undefined;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const operations = await listInTransaction(transaction);
    const existing = operations.find(
      (operation) => operation.operationId === operationId,
    );
    if (!existing) throw new Error("Transaction operation does not exist");
    if (
      existing.state !== "reviewing" ||
      existing.updatedAt !== expectedUpdatedAt
    ) {
      throw new Error("Transaction operation changed since it was loaded");
    }
    const payload = canonicalizeSignedPayload(
      input.rawTransaction,
      input.hash,
      existing.unsignedTransaction,
      existing.chainId,
      existing.signerAddress,
      existing.profile,
    );
    const candidate = revalidateTransactionOperation({
      ...existing,
      state: "signed",
      ...payload,
      updatedAt,
    });
    const result = await transaction.runAsync(
      `UPDATE transaction_operations
       SET state = 'signed', raw_transaction = $rawTransaction,
           hash = $hash, updated_at = $updatedAt
       WHERE operation_id = $operationId AND state = 'reviewing'
         AND updated_at = $expectedUpdatedAt
         AND raw_transaction IS NULL AND hash IS NULL`,
      {
        $operationId: operationId,
        $rawTransaction: payload.rawTransaction,
        $hash: payload.hash,
        $expectedUpdatedAt: expectedUpdatedAt,
        $updatedAt: updatedAt,
      },
    );
    if (result.changes !== 1)
      throw new Error("Signed transaction was not recorded");
    const after = await listInTransaction(transaction);
    persisted = after.find(
      (operation) => operation.operationId === operationId,
    );
    if (!persisted || !operationEquals(persisted, candidate)) {
      throw new Error("Persisted signed transaction verification failed");
    }
  });
  if (!persisted) throw new Error("Signed transaction was not persisted");
  return persisted;
}

export async function beginTransactionSubmission(
  database: SQLiteDatabase,
  input: BeginTransactionSubmissionInput,
): Promise<TransactionOperation> {
  if (
    input.expectedState !== "signed" &&
    input.expectedState !== "submission-uncertain"
  ) {
    invalid("submission prior state");
  }
  return transition(
    database,
    input.operationId,
    input.expectedState,
    "submitting",
    input.expectedUpdatedAt,
    input.updatedAt,
  );
}

/** Performs the submission CAS inside an already-exclusive transaction. */
export async function beginTransactionSubmissionInTransaction(
  database: SQLiteDatabase,
  input: BeginTransactionSubmissionInput,
): Promise<TransactionOperation> {
  if (
    input.expectedState !== "signed" &&
    input.expectedState !== "submission-uncertain"
  ) {
    invalid("submission prior state");
  }
  return transitionInTransaction(
    database,
    input.operationId,
    input.expectedState,
    "submitting",
    input.expectedUpdatedAt,
    input.updatedAt,
  );
}

export async function markTransactionSubmissionUncertain(
  database: SQLiteDatabase,
  input: TransactionOperationTransitionInput,
): Promise<TransactionOperation> {
  return transition(
    database,
    input.operationId,
    "submitting",
    "submission-uncertain",
    input.expectedUpdatedAt,
    input.updatedAt,
  );
}

export async function markTransactionSubmitted(
  database: SQLiteDatabase,
  input: TransactionOperationTransitionInput,
): Promise<TransactionOperation> {
  return transition(
    database,
    input.operationId,
    "submitting",
    "submitted",
    input.expectedUpdatedAt,
    input.updatedAt,
  );
}
