import type { SQLiteDatabase } from "expo-sqlite";
import { getAddress, keccak256, Transaction } from "ethers";

import {
  createEip1559Envelope,
  snapshotEip1559ReplacementIntent,
  type Eip1559Envelope,
} from "../../domain/eip1559Envelope";
import { isSweepCallOperation } from "./sweepOperations";
import { readTransactionOperationInTransaction } from "./transactionOperations";

/**
 * Migrations own schema versioning. The next public-database migration must
 * run and validate this exact DDL; focused tests install it locally only.
 */
export const TRANSACTION_REPLACEMENT_SCHEMA_SQL = [
  "CREATE TABLE transaction_replacement_lineages (",
  "  lineage_id TEXT PRIMARY KEY NOT NULL CHECK (",
  "    length(lineage_id) = 69 AND substr(lineage_id, 1, 5) = 'txrl:' AND",
  "    substr(lineage_id, 6) NOT GLOB '*[^0-9a-f]*'",
  "  ),",
  "  original_operation_id TEXT NOT NULL UNIQUE",
  "    REFERENCES transaction_operations(operation_id) ON DELETE RESTRICT CHECK (",
  "      length(original_operation_id) = 37 AND substr(original_operation_id, 1, 5) = 'txop:' AND",
  "      substr(original_operation_id, 6) NOT GLOB '*[^0-9a-f]*'",
  "    ),",
  "  original_hash TEXT NOT NULL UNIQUE CHECK (length(original_hash) = 66 AND",
  "    substr(original_hash, 1, 2) = '0x' AND substr(original_hash, 3) NOT GLOB '*[^0-9a-f]*'),",
  "  chain_id TEXT NOT NULL CHECK (length(chain_id) BETWEEN 8 AND 22 AND",
  "    substr(chain_id, 1, 7) = 'eip155:' AND substr(chain_id, 8) NOT GLOB '*[^0-9]*' AND",
  "    substr(chain_id, 8, 1) != '0'),",
  "  signer_address TEXT NOT NULL CHECK (length(signer_address) = 42 AND",
  "    substr(signer_address, 1, 2) = '0x' AND substr(signer_address, 3) NOT GLOB '*[^0-9A-Fa-f]*'),",
  "  signer_account_id TEXT NOT NULL CHECK (length(signer_account_id) = 81 AND",
  "    substr(signer_account_id, 1, 6) = 'local:' AND substr(signer_account_id, 7, 32) NOT GLOB '*[^0-9a-f]*' AND",
  "    substr(signer_account_id, 39, 1) = ':' AND substr(signer_account_id, 40, 2) = '0x' AND",
  "    substr(signer_account_id, 42) NOT GLOB '*[^0-9a-f]*'),",
  "  config_fingerprint TEXT NOT NULL CHECK (length(config_fingerprint) = 66 AND",
  "    substr(config_fingerprint, 1, 2) = '0x' AND substr(config_fingerprint, 3) NOT GLOB '*[^0-9a-f]*'),",
  "  original_unsigned_transaction TEXT NOT NULL CHECK (length(original_unsigned_transaction) BETWEEN 6 AND 2050 AND",
  "    length(original_unsigned_transaction) % 2 = 0 AND substr(original_unsigned_transaction, 1, 4) = '0x02' AND",
  "    substr(original_unsigned_transaction, 5) NOT GLOB '*[^0-9a-f]*'),",
  "  original_raw_transaction TEXT NOT NULL CHECK (length(original_raw_transaction) BETWEEN 6 AND 2050 AND",
  "    length(original_raw_transaction) % 2 = 0 AND substr(original_raw_transaction, 1, 4) = '0x02' AND",
  "    substr(original_raw_transaction, 5) NOT GLOB '*[^0-9a-f]*'),",
  "  original_envelope_fingerprint TEXT NOT NULL CHECK (length(original_envelope_fingerprint) = 66 AND",
  "    substr(original_envelope_fingerprint, 1, 2) = '0x' AND substr(original_envelope_fingerprint, 3) NOT GLOB '*[^0-9a-f]*'),",
  "  created_at INTEGER NOT NULL CHECK (created_at BETWEEN 1 AND 8640000000000000)",
  ") STRICT;",
  "",
  "CREATE TABLE transaction_replacement_attempts (",
  "  attempt_id TEXT PRIMARY KEY NOT NULL CHECK (length(attempt_id) = 37 AND",
  "    substr(attempt_id, 1, 5) = 'txra:' AND substr(attempt_id, 6) NOT GLOB '*[^0-9a-f]*'),",
  "  lineage_id TEXT NOT NULL",
  "    REFERENCES transaction_replacement_lineages(lineage_id) ON DELETE RESTRICT,",
  "  replacement_kind TEXT NOT NULL CHECK (replacement_kind IN ('speed-up', 'cancel')),",
  "  state TEXT NOT NULL CHECK (state IN (",
  "    'reviewing', 'interrupted', 'signed', 'signed-resolution-required', 'submitting',",
  "    'submission-uncertain', 'submitted', 'confirmed', 'original-confirmed'",
  "  )),",
  "  config_fingerprint TEXT NOT NULL CHECK (length(config_fingerprint) = 66 AND",
  "    substr(config_fingerprint, 1, 2) = '0x' AND substr(config_fingerprint, 3) NOT GLOB '*[^0-9a-f]*'),",
  "  preflight_fingerprint TEXT NOT NULL CHECK (length(preflight_fingerprint) = 66 AND",
  "    substr(preflight_fingerprint, 1, 2) = '0x' AND substr(preflight_fingerprint, 3) NOT GLOB '*[^0-9a-f]*'),",
  "  observed_at INTEGER NOT NULL CHECK (observed_at BETWEEN 1 AND 8640000000000000),",
  "  expires_at INTEGER NOT NULL CHECK (expires_at > observed_at AND expires_at <= 8640000000000000 AND expires_at - observed_at <= 60000),",
  "  candidate_fingerprints_json TEXT NOT NULL CHECK (length(candidate_fingerprints_json) BETWEEN 68 AND 4096 AND json_valid(candidate_fingerprints_json)),",
  "  candidate_unsigned_transactions_json TEXT NOT NULL CHECK (length(candidate_unsigned_transactions_json) BETWEEN 9 AND 65698 AND json_valid(candidate_unsigned_transactions_json)),",
  "  market_max_base_fee_per_gas TEXT NOT NULL CHECK (length(market_max_base_fee_per_gas) BETWEEN 1 AND 78 AND market_max_base_fee_per_gas NOT GLOB '*[^0-9]*'),",
  "  market_max_priority_fee_per_gas TEXT NOT NULL CHECK (length(market_max_priority_fee_per_gas) BETWEEN 1 AND 78 AND market_max_priority_fee_per_gas NOT GLOB '*[^0-9]*'),",
  "  replacement_unsigned_transaction TEXT NOT NULL CHECK (length(replacement_unsigned_transaction) BETWEEN 6 AND 2050 AND",
  "    length(replacement_unsigned_transaction) % 2 = 0 AND substr(replacement_unsigned_transaction, 1, 4) = '0x02' AND",
  "    substr(replacement_unsigned_transaction, 5) NOT GLOB '*[^0-9a-f]*'),",
  "  replacement_envelope_fingerprint TEXT NOT NULL CHECK (length(replacement_envelope_fingerprint) = 66 AND",
  "    substr(replacement_envelope_fingerprint, 1, 2) = '0x' AND substr(replacement_envelope_fingerprint, 3) NOT GLOB '*[^0-9a-f]*'),",
  "  raw_transaction TEXT,",
  "  hash TEXT,",
  "  submission_started_at INTEGER,",
  "  submission_uncertain_at INTEGER,",
  "  submission_retry_count INTEGER NOT NULL DEFAULT 0 CHECK (submission_retry_count IN (0, 1)),",
  "  submitted_at INTEGER,",
  "  receipt_transaction_hash TEXT,",
  "  receipt_block_hash TEXT,",
  "  receipt_block_number TEXT,",
  "  receipt_status INTEGER,",
  "  created_at INTEGER NOT NULL CHECK (created_at BETWEEN 1 AND 8640000000000000),",
  "  updated_at INTEGER NOT NULL CHECK (updated_at BETWEEN created_at AND 8640000000000000),",
  "  CHECK (",
  "    (state IN ('reviewing', 'interrupted') AND raw_transaction IS NULL AND hash IS NULL) OR",
  "    (state IN ('signed', 'signed-resolution-required', 'submitting', 'submission-uncertain', 'submitted', 'confirmed', 'original-confirmed')",
  "      AND raw_transaction IS NOT NULL AND length(raw_transaction) BETWEEN 6 AND 2050 AND",
  "      length(raw_transaction) % 2 = 0 AND substr(raw_transaction, 1, 4) = '0x02' AND",
  "      substr(raw_transaction, 5) NOT GLOB '*[^0-9a-f]*' AND hash IS NOT NULL AND",
  "      length(hash) = 66 AND substr(hash, 1, 2) = '0x' AND substr(hash, 3) NOT GLOB '*[^0-9a-f]*')",
  "  ),",
  "  CHECK (",
  "    (state IN ('confirmed', 'original-confirmed') AND receipt_transaction_hash IS NOT NULL",
  "      AND receipt_block_hash IS NOT NULL AND receipt_block_number IS NOT NULL",
  "      AND length(receipt_transaction_hash) = 66 AND substr(receipt_transaction_hash, 1, 2) = '0x' AND",
  "      substr(receipt_transaction_hash, 3) NOT GLOB '*[^0-9a-f]*' AND length(receipt_block_hash) = 66 AND",
  "      substr(receipt_block_hash, 1, 2) = '0x' AND substr(receipt_block_hash, 3) NOT GLOB '*[^0-9a-f]*' AND",
  "      length(receipt_block_number) BETWEEN 3 AND 66 AND substr(receipt_block_number, 1, 2) = '0x' AND",
  "      substr(receipt_block_number, 3) NOT GLOB '*[^0-9a-f]*' AND receipt_status IN (0, 1)) OR",
  "    (state NOT IN ('confirmed', 'original-confirmed') AND receipt_transaction_hash IS NULL",
  "      AND receipt_block_hash IS NULL AND receipt_block_number IS NULL",
  "      AND receipt_status IS NULL)",
  "  )",
  "  CHECK ((state IN ('reviewing', 'interrupted', 'signed', 'signed-resolution-required') AND submission_retry_count = 0) OR",
  "    state IN ('submitting', 'submission-uncertain', 'submitted', 'confirmed', 'original-confirmed'))",
  "  CHECK (",
  "    (state IN ('reviewing', 'interrupted', 'signed', 'signed-resolution-required') AND submission_started_at IS NULL AND submission_uncertain_at IS NULL AND submitted_at IS NULL) OR",
  "    (state = 'submitting' AND submission_started_at IS NOT NULL AND submitted_at IS NULL AND",
  "      ((submission_retry_count = 0 AND submission_uncertain_at IS NULL) OR (submission_retry_count = 1 AND submission_uncertain_at IS NOT NULL))) OR",
  "    (state = 'submission-uncertain' AND submission_started_at IS NOT NULL AND submission_uncertain_at IS NOT NULL AND submitted_at IS NULL) OR",
  "    (state = 'submitted' AND submission_started_at IS NOT NULL AND submitted_at IS NOT NULL) OR",
  "    (state = 'confirmed' AND submission_started_at IS NOT NULL AND (submitted_at IS NOT NULL OR submission_uncertain_at IS NOT NULL)) OR",
  "    (state = 'original-confirmed' AND ((submission_started_at IS NULL AND submission_uncertain_at IS NULL AND submitted_at IS NULL) OR",
  "      (submission_started_at IS NOT NULL AND (submitted_at IS NOT NULL OR submission_uncertain_at IS NOT NULL))))",
  "  ),",
  "  CHECK ((submission_started_at IS NULL OR submission_started_at BETWEEN 1 AND 8640000000000000) AND",
  "    (submission_uncertain_at IS NULL OR submission_uncertain_at BETWEEN 1 AND 8640000000000000) AND",
  "    (submitted_at IS NULL OR submitted_at BETWEEN 1 AND 8640000000000000))",
  ") STRICT;",
  "",
  "CREATE UNIQUE INDEX transaction_replacement_attempts_one_active_lineage",
  "  ON transaction_replacement_attempts(lineage_id)",
  "  WHERE state IN ('reviewing', 'signed', 'signed-resolution-required', 'submitting', 'submission-uncertain', 'submitted');",
  "",
  "CREATE INDEX transaction_replacement_attempts_recovery",
  "  ON transaction_replacement_attempts(state, updated_at, attempt_id);",
].join("\n");

const OPERATION_ID = /^txop:[0-9a-f]{32}$/u;
const LINEAGE_ID = /^txrl:[0-9a-f]{64}$/u;
const ATTEMPT_ID = /^txra:[0-9a-f]{32}$/u;
const HASH = /^0x[0-9a-f]{64}$/u;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/u;
const SIGNER_ACCOUNT_ID = /^local:[0-9a-f]{32}:0x[0-9a-f]{40}$/u;
const CHAIN_ID = /^eip155:[1-9][0-9]*$/u;
const TYPE_2 = /^0x02(?:[0-9a-f]{2})+$/u;
const DECIMAL = /^(?:0|[1-9][0-9]*)$/u;
const QUANTITY = /^0x(?:0|[1-9a-f][0-9a-f]*)$/u;
/** Keeps transaction_operations' combined protected-id validator below 960. */
export const MAX_TRANSACTION_REPLACEMENT_LINEAGES = 64;
/** Four retained attempts per lineage bounds standalone replacement records to 256. */
export const MAX_TRANSACTION_REPLACEMENT_ATTEMPTS_PER_LINEAGE = 4;
const MAX_CANDIDATES = 32;
const MAX_JSON_BYTES = 4_096;
const MAX_CANDIDATE_JSON_BYTES = 65_698;
const MAX_DATE = 8_640_000_000_000_000;
const ACTIVE_STATES = new Set([
  "reviewing",
  "signed",
  "signed-resolution-required",
  "submitting",
  "submission-uncertain",
  "submitted",
]);

export type TransactionReplacementAttemptState =
  | "reviewing"
  | "interrupted"
  | "signed"
  | "signed-resolution-required"
  | "submitting"
  | "submission-uncertain"
  | "submitted"
  | "confirmed"
  | "original-confirmed";

export type TransactionReplacementPersistenceErrorCode =
  | "invalid-lineage"
  | "invalid-attempt"
  | "original-not-found"
  | "original-not-submitted"
  | "original-not-type2"
  | "original-managed-by-sweep"
  | "original-corrupt"
  | "active-replacement"
  | "attempt-not-found"
  | "attempt-state-conflict"
  | "attempt-version-conflict"
  | "lineage-resolved"
  | "replacement-capacity";

export class TransactionReplacementPersistenceError extends Error {
  constructor(readonly code: TransactionReplacementPersistenceErrorCode) {
    super("Transaction replacement persistence failed: " + code);
    this.name = "TransactionReplacementPersistenceError";
  }
}

export interface TransactionReplacementLineage {
  readonly lineageId: string;
  readonly originalOperationId: string;
  readonly originalHash: string;
  readonly chainId: string;
  readonly signerAddress: string;
  readonly signerAccountId: string;
  readonly configFingerprint: string;
  readonly original: Eip1559Envelope;
  readonly originalRawTransaction: string;
  readonly createdAt: number;
}

export interface TransactionReplacementReceipt {
  readonly transactionHash: string;
  readonly blockHash: string;
  readonly blockNumber: string;
  readonly status: 0 | 1;
}

export interface TransactionReplacementAttempt {
  readonly attemptId: string;
  readonly lineageId: string;
  readonly replacementKind: "speed-up" | "cancel";
  readonly state: TransactionReplacementAttemptState;
  readonly configFingerprint: string;
  readonly preflightFingerprint: string;
  readonly observedAt: number;
  readonly expiresAt: number;
  readonly candidateFingerprints: readonly string[];
  /** Canonical fingerprint-ascending unsigned pair candidates retained for audit/recovery. */
  readonly candidateUnsignedTransactions: readonly string[];
  readonly market: Readonly<{
    readonly maxBaseFeePerGas: bigint;
    readonly maxPriorityFeePerGas: bigint;
  }>;
  readonly replacement: Eip1559Envelope;
  readonly rawTransaction: string | null;
  readonly hash: string | null;
  readonly submissionStartedAt: number | null;
  readonly submissionUncertainAt: number | null;
  /** One explicit exact-byte retry is permitted after uncertain transport. */
  readonly submissionRetryCount: 0 | 1;
  readonly submittedAt: number | null;
  readonly receipt: TransactionReplacementReceipt | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

interface LineageRow {
  readonly lineage_id: unknown;
  readonly original_operation_id: unknown;
  readonly original_hash: unknown;
  readonly chain_id: unknown;
  readonly signer_address: unknown;
  readonly signer_account_id: unknown;
  readonly config_fingerprint: unknown;
  readonly original_unsigned_transaction: unknown;
  readonly original_raw_transaction: unknown;
  readonly original_envelope_fingerprint: unknown;
  readonly created_at: unknown;
}

interface AttemptRow {
  readonly attempt_id: unknown;
  readonly lineage_id: unknown;
  readonly replacement_kind: unknown;
  readonly state: unknown;
  readonly config_fingerprint: unknown;
  readonly preflight_fingerprint: unknown;
  readonly observed_at: unknown;
  readonly expires_at: unknown;
  readonly candidate_fingerprints_json: unknown;
  readonly candidate_unsigned_transactions_json: unknown;
  readonly market_max_base_fee_per_gas: unknown;
  readonly market_max_priority_fee_per_gas: unknown;
  readonly replacement_unsigned_transaction: unknown;
  readonly replacement_envelope_fingerprint: unknown;
  readonly raw_transaction: unknown;
  readonly hash: unknown;
  readonly submission_started_at: unknown;
  readonly submission_uncertain_at: unknown;
  readonly submission_retry_count: unknown;
  readonly submitted_at: unknown;
  readonly receipt_transaction_hash: unknown;
  readonly receipt_block_hash: unknown;
  readonly receipt_block_number: unknown;
  readonly receipt_status: unknown;
  readonly created_at: unknown;
  readonly updated_at: unknown;
}

function fail(code: TransactionReplacementPersistenceErrorCode): never {
  throw new TransactionReplacementPersistenceError(code);
}

function id(
  candidate: unknown,
  regex: RegExp,
  code: TransactionReplacementPersistenceErrorCode,
): string {
  if (typeof candidate !== "string" || !regex.test(candidate)) fail(code);
  return candidate;
}

function timestamp(
  candidate: unknown,
  code: TransactionReplacementPersistenceErrorCode,
  nullable = false,
): number | null {
  if (candidate === null && nullable) return null;
  if (
    !Number.isSafeInteger(candidate) ||
    (candidate as number) <= 0 ||
    (candidate as number) > MAX_DATE
  ) {
    fail(code);
  }
  return candidate as number;
}

function decimal(
  candidate: unknown,
  code: TransactionReplacementPersistenceErrorCode,
): bigint {
  if (typeof candidate !== "string" || !DECIMAL.test(candidate)) fail(code);
  try {
    return BigInt(candidate);
  } catch {
    fail(code);
  }
}

function canonicalAddress(
  candidate: unknown,
  code: TransactionReplacementPersistenceErrorCode,
): string {
  if (typeof candidate !== "string" || !ADDRESS.test(candidate)) fail(code);
  try {
    return getAddress(candidate);
  } catch {
    fail(code);
  }
}

function envelopeFromUnsigned(
  candidate: unknown,
  chainId: string,
  code: TransactionReplacementPersistenceErrorCode,
): Eip1559Envelope {
  if (
    typeof candidate !== "string" ||
    !TYPE_2.test(candidate) ||
    !CHAIN_ID.test(chainId)
  )
    fail(code);
  try {
    const transaction = Transaction.from(candidate);
    if (
      transaction.type !== 2 ||
      transaction.signature !== null ||
      transaction.unsignedSerialized !== candidate ||
      transaction.chainId !== BigInt(chainId.slice(7)) ||
      transaction.accessList?.length !== 0 ||
      transaction.maxFeePerGas === null ||
      transaction.maxPriorityFeePerGas === null
    ) {
      fail(code);
    }
    const envelope = createEip1559Envelope({
      chainId,
      nonce: BigInt(transaction.nonce),
      to: transaction.to,
      value: transaction.value,
      data: transaction.data,
      gasLimit: transaction.gasLimit,
      maxFeePerGas: transaction.maxFeePerGas,
      maxPriorityFeePerGas: transaction.maxPriorityFeePerGas,
    });
    if (envelope.unsignedSerialized !== candidate) fail(code);
    return envelope;
  } catch (error) {
    if (error instanceof TransactionReplacementPersistenceError) throw error;
    fail(code);
  }
}

function fingerprintList(
  candidate: unknown,
  code: TransactionReplacementPersistenceErrorCode,
): readonly string[] {
  if (
    !Array.isArray(candidate) ||
    candidate.length < 1 ||
    candidate.length > MAX_CANDIDATES
  )
    fail(code);
  const values = candidate.map((value) => id(value, HASH, code));
  if (
    new Set(values).size !== values.length ||
    values.some((value, index) => index > 0 && values[index - 1]! >= value)
  ) {
    fail(code);
  }
  return Object.freeze(values);
}

function parseFingerprintList(candidate: unknown): readonly string[] {
  if (
    typeof candidate !== "string" ||
    new TextEncoder().encode(candidate).byteLength > MAX_JSON_BYTES
  ) {
    fail("invalid-attempt");
  }
  try {
    return fingerprintList(JSON.parse(candidate), "invalid-attempt");
  } catch (error) {
    if (error instanceof TransactionReplacementPersistenceError) throw error;
    fail("invalid-attempt");
  }
}

function candidateUnsignedTransactions(
  candidate: unknown,
  chainId: string,
  fingerprints: readonly string[],
  code: TransactionReplacementPersistenceErrorCode,
): readonly string[] {
  if (!Array.isArray(candidate) || candidate.length !== fingerprints.length)
    fail(code);
  const values = candidate.map((value) =>
    envelopeFromUnsigned(value, chainId, code),
  );
  if (
    values.some(
      (value, index) =>
        value.fingerprint !== fingerprints[index] ||
        value.unsignedSerialized !== candidate[index],
    )
  ) {
    fail(code);
  }
  return Object.freeze(values.map((value) => value.unsignedSerialized));
}

function parseCandidateUnsignedTransactions(
  candidate: unknown,
  chainId: string,
  fingerprints: readonly string[],
): readonly string[] {
  if (
    typeof candidate !== "string" ||
    new TextEncoder().encode(candidate).byteLength > MAX_CANDIDATE_JSON_BYTES
  ) {
    fail("invalid-attempt");
  }
  try {
    return candidateUnsignedTransactions(
      JSON.parse(candidate),
      chainId,
      fingerprints,
      "invalid-attempt",
    );
  } catch (error) {
    if (error instanceof TransactionReplacementPersistenceError) throw error;
    fail("invalid-attempt");
  }
}

function state(candidate: unknown): TransactionReplacementAttemptState {
  if (
    candidate !== "reviewing" &&
    candidate !== "interrupted" &&
    candidate !== "signed" &&
    candidate !== "signed-resolution-required" &&
    candidate !== "submitting" &&
    candidate !== "submission-uncertain" &&
    candidate !== "submitted" &&
    candidate !== "confirmed" &&
    candidate !== "original-confirmed"
  ) {
    fail("invalid-attempt");
  }
  return candidate;
}

function decodeLineage(row: LineageRow): TransactionReplacementLineage {
  const originalHash = id(row.original_hash, HASH, "invalid-lineage");
  const chainId = id(row.chain_id, CHAIN_ID, "invalid-lineage");
  const original = envelopeFromUnsigned(
    row.original_unsigned_transaction,
    chainId,
    "invalid-lineage",
  );
  const lineageId = id(row.lineage_id, LINEAGE_ID, "invalid-lineage");
  if (
    lineageId !== "txrl:" + originalHash.slice(2) ||
    original.fingerprint !== row.original_envelope_fingerprint
  ) {
    fail("invalid-lineage");
  }
  const signerAddress = canonicalAddress(row.signer_address, "invalid-lineage");
  const originalRawTransaction = id(
    row.original_raw_transaction,
    TYPE_2,
    "invalid-lineage",
  );
  try {
    const signed = Transaction.from(originalRawTransaction);
    if (
      signed.type !== 2 ||
      signed.unsignedSerialized !== original.unsignedSerialized ||
      signed.hash !== originalHash ||
      signed.from !== signerAddress ||
      keccak256(originalRawTransaction) !== originalHash
    ) {
      fail("invalid-lineage");
    }
  } catch (error) {
    if (error instanceof TransactionReplacementPersistenceError) throw error;
    fail("invalid-lineage");
  }
  return Object.freeze({
    lineageId,
    originalOperationId: id(
      row.original_operation_id,
      OPERATION_ID,
      "invalid-lineage",
    ),
    originalHash,
    chainId,
    signerAddress,
    signerAccountId: id(
      row.signer_account_id,
      SIGNER_ACCOUNT_ID,
      "invalid-lineage",
    ),
    configFingerprint: id(row.config_fingerprint, HASH, "invalid-lineage"),
    original,
    originalRawTransaction,
    createdAt: timestamp(row.created_at, "invalid-lineage") as number,
  });
}

function decodeAttempt(
  row: AttemptRow,
  lineage: TransactionReplacementLineage,
): TransactionReplacementAttempt {
  const attemptState = state(row.state);
  const replacement = envelopeFromUnsigned(
    row.replacement_unsigned_transaction,
    lineage.chainId,
    "invalid-attempt",
  );
  if (replacement.fingerprint !== row.replacement_envelope_fingerprint)
    fail("invalid-attempt");
  const raw = row.raw_transaction;
  const storedHash = row.hash;
  if (attemptState === "reviewing" || attemptState === "interrupted") {
    if (raw !== null || storedHash !== null) fail("invalid-attempt");
  } else {
    if (
      typeof raw !== "string" ||
      !TYPE_2.test(raw) ||
      typeof storedHash !== "string" ||
      !HASH.test(storedHash)
    ) {
      fail("invalid-attempt");
    }
    try {
      const signed = Transaction.from(raw);
      if (
        signed.type !== 2 ||
        signed.unsignedSerialized !== replacement.unsignedSerialized ||
        signed.from !== lineage.signerAddress ||
        signed.hash !== storedHash ||
        keccak256(raw) !== storedHash
      ) {
        fail("invalid-attempt");
      }
    } catch (error) {
      if (error instanceof TransactionReplacementPersistenceError) throw error;
      fail("invalid-attempt");
    }
  }
  const receiptFields = [
    row.receipt_transaction_hash,
    row.receipt_block_hash,
    row.receipt_block_number,
    row.receipt_status,
  ];
  let receipt: TransactionReplacementReceipt | null = null;
  if (attemptState === "confirmed" || attemptState === "original-confirmed") {
    if (
      storedHash === null ||
      row.receipt_transaction_hash !==
        (attemptState === "confirmed" ? storedHash : lineage.originalHash) ||
      typeof row.receipt_block_number !== "string" ||
      !QUANTITY.test(row.receipt_block_number) ||
      (row.receipt_status !== 0 && row.receipt_status !== 1)
    ) {
      fail("invalid-attempt");
    }
    receipt = Object.freeze({
      transactionHash: id(
        row.receipt_transaction_hash,
        HASH,
        "invalid-attempt",
      ),
      blockHash: id(row.receipt_block_hash, HASH, "invalid-attempt"),
      blockNumber: row.receipt_block_number,
      status: row.receipt_status,
    });
  } else if (receiptFields.some((value) => value !== null)) {
    fail("invalid-attempt");
  }
  const started = timestamp(row.submission_started_at, "invalid-attempt", true);
  const uncertain = timestamp(
    row.submission_uncertain_at,
    "invalid-attempt",
    true,
  );
  const submitted = timestamp(row.submitted_at, "invalid-attempt", true);
  if (row.submission_retry_count !== 0 && row.submission_retry_count !== 1)
    fail("invalid-attempt");
  if (
    (attemptState === "submitting" &&
      (started === null ||
        submitted !== null ||
        (row.submission_retry_count === 0
          ? uncertain !== null
          : uncertain === null))) ||
    (attemptState === "submission-uncertain" &&
      (started === null || uncertain === null || submitted !== null)) ||
    (attemptState === "submitted" &&
      (started === null || submitted === null)) ||
    (attemptState === "confirmed" &&
      (started === null || (submitted === null && uncertain === null))) ||
    (attemptState === "original-confirmed" &&
      !(
        (started === null && uncertain === null && submitted === null) ||
        (started !== null && (submitted !== null || uncertain !== null))
      )) ||
    ((attemptState === "reviewing" ||
      attemptState === "interrupted" ||
      attemptState === "signed" ||
      attemptState === "signed-resolution-required") &&
      (started !== null || uncertain !== null || submitted !== null))
  ) {
    fail("invalid-attempt");
  }
  const observedAt = timestamp(row.observed_at, "invalid-attempt") as number;
  const expiresAt = timestamp(row.expires_at, "invalid-attempt") as number;
  if (expiresAt <= observedAt || expiresAt - observedAt > 60_000)
    fail("invalid-attempt");
  const candidates = parseFingerprintList(row.candidate_fingerprints_json);
  const candidateUnsignedTransactions = parseCandidateUnsignedTransactions(
    row.candidate_unsigned_transactions_json,
    lineage.chainId,
    candidates,
  );
  if (!candidates.includes(lineage.original.fingerprint))
    fail("invalid-attempt");
  const createdAt = timestamp(row.created_at, "invalid-attempt") as number;
  const updatedAt = timestamp(row.updated_at, "invalid-attempt") as number;
  if (updatedAt < createdAt || row.lineage_id !== lineage.lineageId)
    fail("invalid-attempt");
  if (row.replacement_kind !== "speed-up" && row.replacement_kind !== "cancel")
    fail("invalid-attempt");
  return Object.freeze({
    attemptId: id(row.attempt_id, ATTEMPT_ID, "invalid-attempt"),
    lineageId: lineage.lineageId,
    replacementKind: row.replacement_kind,
    state: attemptState,
    configFingerprint: id(row.config_fingerprint, HASH, "invalid-attempt"),
    preflightFingerprint: id(
      row.preflight_fingerprint,
      HASH,
      "invalid-attempt",
    ),
    observedAt,
    expiresAt,
    candidateFingerprints: candidates,
    candidateUnsignedTransactions,
    market: Object.freeze({
      maxBaseFeePerGas: decimal(
        row.market_max_base_fee_per_gas,
        "invalid-attempt",
      ),
      maxPriorityFeePerGas: decimal(
        row.market_max_priority_fee_per_gas,
        "invalid-attempt",
      ),
    }),
    replacement,
    rawTransaction: raw as string | null,
    hash: storedHash as string | null,
    submissionStartedAt: started,
    submissionUncertainAt: uncertain,
    submittedAt: submitted,
    submissionRetryCount: row.submission_retry_count as 0 | 1,
    receipt,
    createdAt,
    updatedAt,
  });
}

async function lineageInTransaction(
  database: SQLiteDatabase,
  lineageId: unknown,
): Promise<TransactionReplacementLineage | null> {
  const expected = id(lineageId, LINEAGE_ID, "invalid-lineage");
  const row = await database.getFirstAsync<LineageRow>(
    "SELECT lineage_id, original_operation_id, original_hash, chain_id, signer_address, signer_account_id, " +
      "config_fingerprint, original_unsigned_transaction, original_raw_transaction, original_envelope_fingerprint, created_at " +
      "FROM transaction_replacement_lineages WHERE lineage_id = $lineageId",
    { $lineageId: expected },
  );
  return row == null ? null : decodeLineage(row);
}

async function attemptsInTransaction(
  database: SQLiteDatabase,
  lineage: TransactionReplacementLineage,
): Promise<readonly TransactionReplacementAttempt[]> {
  const rows = await database.getAllAsync<AttemptRow>(
    "SELECT attempt_id, lineage_id, replacement_kind, state, config_fingerprint, " +
      "preflight_fingerprint, observed_at, expires_at, candidate_fingerprints_json, candidate_unsigned_transactions_json, " +
      "market_max_base_fee_per_gas, market_max_priority_fee_per_gas, " +
      "replacement_unsigned_transaction, replacement_envelope_fingerprint, raw_transaction, hash, " +
      "submission_started_at, submission_uncertain_at, submission_retry_count, submitted_at, receipt_transaction_hash, " +
      "receipt_block_hash, receipt_block_number, receipt_status, created_at, updated_at " +
      "FROM transaction_replacement_attempts WHERE lineage_id = $lineageId " +
      "ORDER BY created_at ASC, attempt_id ASC LIMIT 5",
    { $lineageId: lineage.lineageId },
  );
  if (rows.length > MAX_TRANSACTION_REPLACEMENT_ATTEMPTS_PER_LINEAGE)
    fail("replacement-capacity");
  const attempts = rows.map((row) => decodeAttempt(row, lineage));
  if (attempts.filter((attempt) => ACTIVE_STATES.has(attempt.state)).length > 1)
    fail("invalid-attempt");
  return Object.freeze(attempts);
}

/**
 * Migration-time/read-only validator. The caller already owns the exclusive
 * transaction; this function neither opens a transaction nor mutates rows.
 */
export async function validateTransactionReplacementPersistenceInTransaction(
  database: SQLiteDatabase,
): Promise<void> {
  const rows = await database.getAllAsync<LineageRow>(
    "SELECT lineage_id, original_operation_id, original_hash, chain_id, signer_address, signer_account_id, " +
      "config_fingerprint, original_unsigned_transaction, original_raw_transaction, original_envelope_fingerprint, created_at " +
      "FROM transaction_replacement_lineages ORDER BY created_at ASC, lineage_id ASC LIMIT 65",
  );
  if (rows.length > MAX_TRANSACTION_REPLACEMENT_LINEAGES)
    fail("replacement-capacity");
  let totalAttempts = 0;
  for (const row of rows) {
    const lineage = decodeLineage(row);
    const source = await readTransactionOperationInTransaction(
      database,
      lineage.originalOperationId,
    );
    if (
      source === null ||
      source.state !== "submitted" ||
      source.hash !== lineage.originalHash ||
      source.chainId !== lineage.chainId ||
      source.signerAddress !== lineage.signerAddress ||
      source.signerId !== lineage.signerAccountId ||
      source.configFingerprint !== lineage.configFingerprint ||
      source.unsignedTransaction !== lineage.original.unsignedSerialized ||
      source.rawTransaction !== lineage.originalRawTransaction
    ) {
      fail("invalid-lineage");
    }
    const attempts = await attemptsInTransaction(database, lineage);
    totalAttempts += attempts.length;
    if (
      totalAttempts >
      MAX_TRANSACTION_REPLACEMENT_LINEAGES *
        MAX_TRANSACTION_REPLACEMENT_ATTEMPTS_PER_LINEAGE
    ) {
      fail("replacement-capacity");
    }
  }
}

async function attemptInTransaction(
  database: SQLiteDatabase,
  attemptId: unknown,
): Promise<Readonly<{
  lineage: TransactionReplacementLineage;
  attempt: TransactionReplacementAttempt;
}> | null> {
  const expected = id(attemptId, ATTEMPT_ID, "invalid-attempt");
  const row = await database.getFirstAsync<{ readonly lineage_id: unknown }>(
    "SELECT lineage_id FROM transaction_replacement_attempts WHERE attempt_id = $attemptId",
    { $attemptId: expected },
  );
  if (row == null) return null;
  const lineage = await lineageInTransaction(database, row.lineage_id);
  if (lineage === null) fail("invalid-attempt");
  const attempt = (await attemptsInTransaction(database, lineage)).find(
    (item) => item.attemptId === expected,
  );
  if (!attempt) fail("invalid-attempt");
  return Object.freeze({ lineage, attempt });
}

function terminalReplacementAttempt(
  attempt: TransactionReplacementAttempt,
): boolean {
  return (
    attempt.state === "interrupted" ||
    attempt.state === "confirmed" ||
    attempt.state === "original-confirmed"
  );
}

/**
 * Removes only fully terminal lineages, oldest first, under bounded storage
 * pressure. This never deletes the source transaction operation itself.
 */
async function pruneTerminalLineagesInTransaction(
  database: SQLiteDatabase,
  maximumRemovals: number,
): Promise<number> {
  if (!Number.isSafeInteger(maximumRemovals) || maximumRemovals < 1)
    fail("invalid-lineage");
  const rows = await database.getAllAsync<{ readonly lineage_id: unknown }>(
    "SELECT lineage_id FROM transaction_replacement_lineages AS lineage " +
      "WHERE NOT EXISTS (SELECT 1 FROM transaction_replacement_attempts AS attempt " +
      "WHERE attempt.lineage_id = lineage.lineage_id AND attempt.state NOT IN ('interrupted', 'confirmed', 'original-confirmed')) " +
      "ORDER BY lineage.created_at ASC, lineage.lineage_id ASC LIMIT $limit",
    { $limit: maximumRemovals },
  );
  for (const row of rows) {
    const lineageId = id(row.lineage_id, LINEAGE_ID, "invalid-lineage");
    await database.runAsync(
      "DELETE FROM transaction_replacement_attempts WHERE lineage_id = $lineageId " +
        "AND state IN ('interrupted', 'confirmed', 'original-confirmed')",
      { $lineageId: lineageId },
    );
    const deletedLineage = await database.runAsync(
      "DELETE FROM transaction_replacement_lineages WHERE lineage_id = $lineageId",
      { $lineageId: lineageId },
    );
    if (deletedLineage.changes !== 1) fail("attempt-version-conflict");
  }
  return rows.length;
}

async function pruneTerminalAttemptsInTransaction(
  database: SQLiteDatabase,
  attempts: readonly TransactionReplacementAttempt[],
  keep: number,
): Promise<void> {
  const removable = attempts.filter(terminalReplacementAttempt);
  const needed = attempts.length - keep + 1;
  if (removable.length < needed) fail("replacement-capacity");
  for (const attempt of removable.slice(0, needed)) {
    const deleted = await database.runAsync(
      "DELETE FROM transaction_replacement_attempts WHERE attempt_id = $attemptId " +
        "AND state IN ('interrupted', 'confirmed', 'original-confirmed')",
      { $attemptId: attempt.attemptId },
    );
    if (deleted.changes !== 1) fail("attempt-version-conflict");
  }
}

/**
 * Public maintenance seam for transaction-operation retention. Call before
 * pruning txops; only a lineage removed here releases its source FK.
 */
export async function pruneTerminalTransactionReplacementLineages(
  database: SQLiteDatabase,
  maximumRemovals: unknown,
): Promise<number> {
  let removed: number | undefined;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    removed = await pruneTerminalTransactionReplacementLineagesInTransaction(
      transaction,
      maximumRemovals,
    );
  });
  if (removed === undefined) fail("invalid-lineage");
  return removed;
}

/** Caller-owned transaction variant for transaction-operation retention. */
export async function pruneTerminalTransactionReplacementLineagesInTransaction(
  database: SQLiteDatabase,
  maximumRemovals: unknown,
): Promise<number> {
  if (
    !Number.isSafeInteger(maximumRemovals) ||
    (maximumRemovals as number) < 1 ||
    (maximumRemovals as number) > MAX_TRANSACTION_REPLACEMENT_LINEAGES
  ) {
    fail("invalid-lineage");
  }
  return pruneTerminalLineagesInTransaction(
    database,
    maximumRemovals as number,
  );
}

/** Only an already-acknowledged local type-2 txop can start a lineage. */
export async function admitTransactionReplacementLineage(
  database: SQLiteDatabase,
  input: Readonly<{ originalOperationId: unknown; createdAt: unknown }>,
): Promise<TransactionReplacementLineage> {
  let result: TransactionReplacementLineage | undefined;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const operationId = id(
      input.originalOperationId,
      OPERATION_ID,
      "original-not-found",
    );
    const source = await readTransactionOperationInTransaction(
      transaction,
      operationId,
    );
    if (source === null) fail("original-not-found");
    if (source.state !== "submitted") fail("original-not-submitted");
    // Sweep continuation can settle only the original call's receipt.
    if (await isSweepCallOperation(transaction, operationId))
      fail("original-managed-by-sweep");
    if (source.rawTransaction === null || source.hash === null)
      fail("original-corrupt");
    const chainId = id(source.chainId, CHAIN_ID, "original-corrupt");
    const original = envelopeFromUnsigned(
      source.unsignedTransaction,
      chainId,
      "original-not-type2",
    );
    try {
      const signed = Transaction.from(source.rawTransaction);
      if (
        signed.type !== 2 ||
        signed.unsignedSerialized !== original.unsignedSerialized ||
        signed.hash !== source.hash ||
        signed.from !== source.signerAddress
      ) {
        fail("original-corrupt");
      }
    } catch (error) {
      if (error instanceof TransactionReplacementPersistenceError) throw error;
      fail("original-corrupt");
    }
    const expected: TransactionReplacementLineage = Object.freeze({
      lineageId: "txrl:" + source.hash.slice(2),
      originalOperationId: source.operationId,
      originalHash: source.hash,
      chainId,
      signerAddress: canonicalAddress(source.signerAddress, "original-corrupt"),
      signerAccountId: id(
        source.signerId,
        SIGNER_ACCOUNT_ID,
        "original-corrupt",
      ),
      configFingerprint: id(source.configFingerprint, HASH, "original-corrupt"),
      original,
      originalRawTransaction: source.rawTransaction,
      createdAt: timestamp(input.createdAt, "invalid-lineage") as number,
    });
    const existing = await transaction.getFirstAsync<LineageRow>(
      "SELECT lineage_id, original_operation_id, original_hash, chain_id, signer_address, signer_account_id, " +
        "config_fingerprint, original_unsigned_transaction, original_raw_transaction, original_envelope_fingerprint, created_at " +
        "FROM transaction_replacement_lineages WHERE original_operation_id = $operationId",
      { $operationId: operationId },
    );
    if (existing != null) {
      const stored = decodeLineage(existing);
      if (
        stored.lineageId !== expected.lineageId ||
        stored.originalHash !== expected.originalHash ||
        stored.original.fingerprint !== expected.original.fingerprint ||
        stored.chainId !== expected.chainId ||
        stored.signerAddress !== expected.signerAddress ||
        stored.signerAccountId !== expected.signerAccountId ||
        stored.configFingerprint !== expected.configFingerprint
      ) {
        fail("original-corrupt");
      }
      result = stored;
      return;
    }
    const count = await transaction.getFirstAsync<{ readonly count: unknown }>(
      "SELECT count(*) AS count FROM transaction_replacement_lineages",
    );
    if (
      !Number.isSafeInteger(count?.count) ||
      (count?.count as number) < 0 ||
      (count?.count as number) > MAX_TRANSACTION_REPLACEMENT_LINEAGES
    ) {
      fail("replacement-capacity");
    }
    if (
      (count?.count as number) >= MAX_TRANSACTION_REPLACEMENT_LINEAGES &&
      (await pruneTerminalLineagesInTransaction(transaction, 1)) !== 1
    ) {
      fail("replacement-capacity");
    }
    const inserted = await transaction.runAsync(
      "INSERT INTO transaction_replacement_lineages (" +
        "lineage_id, original_operation_id, original_hash, chain_id, signer_address, signer_account_id, " +
        "config_fingerprint, original_unsigned_transaction, original_raw_transaction, original_envelope_fingerprint, created_at" +
        ") VALUES (" +
        "$lineageId, $operationId, $originalHash, $chainId, $signerAddress, " +
        "$signerAccountId, $configFingerprint, $unsigned, $raw, $fingerprint, $createdAt" +
        ")",
      {
        $lineageId: expected.lineageId,
        $operationId: expected.originalOperationId,
        $originalHash: expected.originalHash,
        $chainId: expected.chainId,
        $signerAddress: expected.signerAddress,
        $signerAccountId: expected.signerAccountId,
        $configFingerprint: expected.configFingerprint,
        $unsigned: expected.original.unsignedSerialized,
        $raw: expected.originalRawTransaction,
        $fingerprint: expected.original.fingerprint,
        $createdAt: expected.createdAt,
      },
    );
    if (inserted.changes !== 1) fail("attempt-version-conflict");
    result = expected;
  });
  if (!result) fail("invalid-lineage");
  return result;
}

export async function readTransactionReplacementLineage(
  database: SQLiteDatabase,
  lineageId: unknown,
): Promise<TransactionReplacementLineage | null> {
  let result: TransactionReplacementLineage | null | undefined;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    result = await lineageInTransaction(transaction, lineageId);
  });
  if (result === undefined) fail("invalid-lineage");
  return result;
}

export async function listTransactionReplacementAttempts(
  database: SQLiteDatabase,
  lineageId: unknown,
): Promise<readonly TransactionReplacementAttempt[]> {
  let result: readonly TransactionReplacementAttempt[] | undefined;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const lineage = await lineageInTransaction(transaction, lineageId);
    result =
      lineage === null
        ? Object.freeze([])
        : await attemptsInTransaction(transaction, lineage);
  });
  if (!result) fail("invalid-attempt");
  return result;
}

export async function readTransactionReplacementAttempt(
  database: SQLiteDatabase,
  attemptId: unknown,
): Promise<TransactionReplacementAttempt | null> {
  let result: TransactionReplacementAttempt | null | undefined;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    result =
      (await attemptInTransaction(transaction, attemptId))?.attempt ?? null;
  });
  if (result === undefined) fail("invalid-attempt");
  return result;
}

export async function readActiveTransactionReplacementAttempt(
  database: SQLiteDatabase,
  lineageId: unknown,
): Promise<TransactionReplacementAttempt | null> {
  const attempts = await listTransactionReplacementAttempts(
    database,
    lineageId,
  );
  return attempts.find((attempt) => ACTIVE_STATES.has(attempt.state)) ?? null;
}

/** Stores the reviewed pair evidence before a dedicated native pair review runs. */
export async function beginTransactionReplacementAttempt(
  database: SQLiteDatabase,
  input: Readonly<{
    attemptId: unknown;
    lineageId: unknown;
    intent: unknown;
    candidateUnsignedTransactions: unknown;
    createdAt: unknown;
    updatedAt: unknown;
  }>,
): Promise<TransactionReplacementAttempt> {
  let result: TransactionReplacementAttempt | undefined;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const lineage = await lineageInTransaction(transaction, input.lineageId);
    if (lineage === null) fail("invalid-lineage");
    const intent = snapshotEip1559ReplacementIntent(input.intent);
    const attemptId = id(input.attemptId, ATTEMPT_ID, "invalid-attempt");
    const createdAt = timestamp(input.createdAt, "invalid-attempt") as number;
    const updatedAt = timestamp(input.updatedAt, "invalid-attempt") as number;
    if (
      updatedAt < createdAt ||
      intent.originalHash !== lineage.originalHash ||
      intent.originalFingerprint !== lineage.original.fingerprint ||
      intent.original.unsignedSerialized !==
        lineage.original.unsignedSerialized ||
      intent.signer !== lineage.signerAddress ||
      intent.configFingerprint !== lineage.configFingerprint ||
      intent.observedAtMs > createdAt
    ) {
      fail("invalid-attempt");
    }
    const candidates = candidateUnsignedTransactions(
      input.candidateUnsignedTransactions,
      lineage.chainId,
      intent.candidateFingerprints,
      "invalid-attempt",
    );
    const candidatesJson = JSON.stringify(candidates);
    if (
      new TextEncoder().encode(candidatesJson).byteLength >
      MAX_CANDIDATE_JSON_BYTES
    ) {
      fail("invalid-attempt");
    }
    const prior = await attemptsInTransaction(transaction, lineage);
    if (
      prior.some(
        (attempt) =>
          attempt.state === "original-confirmed" ||
          (attempt.state === "confirmed" && attempt.receipt?.status === 1),
      )
    ) {
      fail("lineage-resolved");
    }
    if (prior.some((attempt) => ACTIVE_STATES.has(attempt.state)))
      fail("active-replacement");
    if (prior.length >= MAX_TRANSACTION_REPLACEMENT_ATTEMPTS_PER_LINEAGE) {
      await pruneTerminalAttemptsInTransaction(
        transaction,
        prior,
        MAX_TRANSACTION_REPLACEMENT_ATTEMPTS_PER_LINEAGE,
      );
    }
    if (await attemptInTransaction(transaction, attemptId))
      fail("attempt-version-conflict");
    const inserted = await transaction.runAsync(
      "INSERT INTO transaction_replacement_attempts (" +
        "attempt_id, lineage_id, replacement_kind, state, config_fingerprint, " +
        "preflight_fingerprint, observed_at, expires_at, candidate_fingerprints_json, candidate_unsigned_transactions_json, " +
        "market_max_base_fee_per_gas, market_max_priority_fee_per_gas, " +
        "replacement_unsigned_transaction, replacement_envelope_fingerprint, raw_transaction, hash, " +
        "submission_started_at, submission_uncertain_at, submission_retry_count, submitted_at, receipt_transaction_hash, " +
        "receipt_block_hash, receipt_block_number, receipt_status, created_at, updated_at" +
        ") VALUES (" +
        "$attemptId, $lineageId, $kind, 'reviewing', $config, $preflight, $observed, $expires, " +
        "$candidates, $candidateUnsignedTransactions, $baseFee, $priorityFee, $unsigned, $envelope, NULL, NULL, NULL, NULL, 0, " +
        "NULL, NULL, NULL, NULL, NULL, $createdAt, $updatedAt" +
        ")",
      {
        $attemptId: attemptId,
        $lineageId: lineage.lineageId,
        $kind: intent.replacementKind,
        $config: intent.configFingerprint,
        $preflight: intent.fingerprint,
        $observed: intent.observedAtMs,
        $expires: intent.expiresAtMs,
        $candidates: JSON.stringify(intent.candidateFingerprints),
        $candidateUnsignedTransactions: candidatesJson,
        $baseFee: intent.market.maxBaseFeePerGas.toString(),
        $priorityFee: intent.market.maxPriorityFeePerGas.toString(),
        $unsigned: intent.envelope.unsignedSerialized,
        $envelope: intent.envelope.fingerprint,
        $createdAt: createdAt,
        $updatedAt: updatedAt,
      },
    );
    if (inserted.changes !== 1) fail("attempt-version-conflict");
    const stored = await attemptInTransaction(transaction, attemptId);
    if (stored === null) fail("invalid-attempt");
    result = stored.attempt;
  });
  if (!result) fail("invalid-attempt");
  return result;
}

function transitionInput(candidate: unknown) {
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate))
    fail("invalid-attempt");
  const value = candidate as Record<string, unknown>;
  const expected = ["attemptId", "expectedUpdatedAt", "updatedAt"];
  if (
    Object.keys(value).length !== expected.length ||
    expected.some((key) => !Object.hasOwn(value, key))
  ) {
    fail("invalid-attempt");
  }
  const attemptId = id(value.attemptId, ATTEMPT_ID, "invalid-attempt");
  const expectedUpdatedAt = timestamp(
    value.expectedUpdatedAt,
    "invalid-attempt",
  ) as number;
  const updatedAt = timestamp(value.updatedAt, "invalid-attempt") as number;
  if (updatedAt <= expectedUpdatedAt) fail("invalid-attempt");
  return Object.freeze({ attemptId, expectedUpdatedAt, updatedAt });
}

async function updateAttemptState(
  database: SQLiteDatabase,
  input: unknown,
  expectedState:
    | TransactionReplacementAttemptState
    | readonly TransactionReplacementAttemptState[],
  nextState: TransactionReplacementAttemptState,
  extra: Readonly<Record<string, unknown>> = {},
): Promise<TransactionReplacementAttempt> {
  const update = transitionInput(input);
  const allowed = Array.isArray(expectedState)
    ? expectedState
    : [expectedState];
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const found = await attemptInTransaction(transaction, update.attemptId);
    if (found === null) fail("attempt-not-found");
    if (found.attempt.updatedAt !== update.expectedUpdatedAt)
      fail("attempt-version-conflict");
    if (!allowed.includes(found.attempt.state)) fail("attempt-state-conflict");
    const assignments = ["state = $nextState", "updated_at = $updatedAt"];
    const params: Record<string, unknown> = {
      $attemptId: update.attemptId,
      $expectedUpdatedAt: update.expectedUpdatedAt,
      $nextState: nextState,
      $updatedAt: update.updatedAt,
    };
    for (const [column, value] of Object.entries(extra)) {
      assignments.push(column + " = $" + column);
      params["$" + column] = value;
    }
    const changed = await transaction.runAsync(
      "UPDATE transaction_replacement_attempts SET " +
        assignments.join(", ") +
        " WHERE attempt_id = $attemptId AND updated_at = $expectedUpdatedAt",
      params as never,
    );
    if (changed.changes !== 1) fail("attempt-version-conflict");
  });
  const result = await readTransactionReplacementAttempt(
    database,
    update.attemptId,
  );
  if (result === null) fail("invalid-attempt");
  return result;
}

export async function interruptTransactionReplacementAttempt(
  database: SQLiteDatabase,
  input: unknown,
): Promise<TransactionReplacementAttempt> {
  return updateAttemptState(database, input, "reviewing", "interrupted");
}

/** Explicitly discards an unsubmitted signed child recovered after restart. */
export async function discardRecoveredSignedTransactionReplacementAttempt(
  database: SQLiteDatabase,
  input: unknown,
): Promise<TransactionReplacementAttempt> {
  return updateAttemptState(
    database,
    input,
    "signed-resolution-required",
    "interrupted",
    { raw_transaction: null, hash: null },
  );
}

/** Stops an otherwise-submittable signed child when safe original receipt
 * evidence arrives. It remains recoverable only through exact receipts. */
export async function requireSignedTransactionReplacementResolution(
  database: SQLiteDatabase,
  input: unknown,
): Promise<TransactionReplacementAttempt> {
  return updateAttemptState(
    database,
    input,
    "signed",
    "signed-resolution-required",
  );
}

/** Validates pair-bound signed bytes before durable release from native review. */
export async function recordSignedTransactionReplacementAttempt(
  database: SQLiteDatabase,
  input: Readonly<{
    attemptId: unknown;
    expectedUpdatedAt: unknown;
    rawTransaction: unknown;
    hash: unknown;
    updatedAt: unknown;
  }>,
): Promise<TransactionReplacementAttempt> {
  const update = transitionInput({
    attemptId: input.attemptId,
    expectedUpdatedAt: input.expectedUpdatedAt,
    updatedAt: input.updatedAt,
  });
  const current = await readTransactionReplacementAttempt(
    database,
    update.attemptId,
  );
  if (current === null) fail("attempt-not-found");
  if (
    current.state !== "reviewing" ||
    current.updatedAt !== update.expectedUpdatedAt
  ) {
    fail("attempt-state-conflict");
  }
  if (
    typeof input.rawTransaction !== "string" ||
    !TYPE_2.test(input.rawTransaction)
  )
    fail("invalid-attempt");
  const rawTransaction = input.rawTransaction;
  const transactionHash = id(input.hash, HASH, "invalid-attempt");
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const found = await attemptInTransaction(transaction, update.attemptId);
    if (
      found === null ||
      found.attempt.state !== "reviewing" ||
      found.attempt.updatedAt !== update.expectedUpdatedAt
    ) {
      fail("attempt-state-conflict");
    }
    try {
      const signed = Transaction.from(rawTransaction);
      if (
        signed.type !== 2 ||
        signed.unsignedSerialized !==
          found.attempt.replacement.unsignedSerialized ||
        signed.from !== found.lineage.signerAddress ||
        signed.hash !== transactionHash ||
        keccak256(rawTransaction) !== transactionHash
      ) {
        fail("invalid-attempt");
      }
    } catch (error) {
      if (error instanceof TransactionReplacementPersistenceError) throw error;
      fail("invalid-attempt");
    }
    const changed = await transaction.runAsync(
      "UPDATE transaction_replacement_attempts SET state = 'signed', raw_transaction = $raw, " +
        "hash = $hash, updated_at = $updatedAt WHERE attempt_id = $attemptId " +
        "AND state = 'reviewing' AND updated_at = $expectedUpdatedAt",
      {
        $attemptId: update.attemptId,
        $expectedUpdatedAt: update.expectedUpdatedAt,
        $raw: rawTransaction,
        $hash: transactionHash,
        $updatedAt: update.updatedAt,
      },
    );
    if (changed.changes !== 1) fail("attempt-version-conflict");
  });
  const result = await readTransactionReplacementAttempt(
    database,
    update.attemptId,
  );
  if (result === null) fail("invalid-attempt");
  return result;
}

export async function beginTransactionReplacementSubmission(
  database: SQLiteDatabase,
  input: unknown,
): Promise<TransactionReplacementAttempt> {
  const update = transitionInput(input);
  return updateAttemptState(database, update, "signed", "submitting", {
    submission_started_at: update.updatedAt,
  });
}

/**
 * The only transport retry transition. It can resend the already-persisted
 * bytes once; it neither rebuilds evidence nor accepts a newly signed child.
 */
export async function beginExactTransactionReplacementRetry(
  database: SQLiteDatabase,
  input: unknown,
): Promise<TransactionReplacementAttempt> {
  const update = transitionInput(input);
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const found = await attemptInTransaction(transaction, update.attemptId);
    if (found === null) fail("attempt-not-found");
    if (
      found.attempt.state !== "submission-uncertain" ||
      found.attempt.updatedAt !== update.expectedUpdatedAt ||
      found.attempt.submissionRetryCount !== 0 ||
      found.attempt.rawTransaction === null ||
      found.attempt.hash === null
    ) {
      fail("attempt-state-conflict");
    }
    const changed = await transaction.runAsync(
      "UPDATE transaction_replacement_attempts SET state = 'submitting', " +
        "submission_started_at = $updatedAt, submission_retry_count = 1, updated_at = $updatedAt " +
        "WHERE attempt_id = $attemptId AND state = 'submission-uncertain' " +
        "AND submission_retry_count = 0 AND updated_at = $expectedUpdatedAt",
      {
        $attemptId: update.attemptId,
        $expectedUpdatedAt: update.expectedUpdatedAt,
        $updatedAt: update.updatedAt,
      },
    );
    if (changed.changes !== 1) fail("attempt-version-conflict");
  });
  const result = await readTransactionReplacementAttempt(
    database,
    update.attemptId,
  );
  if (result === null) fail("invalid-attempt");
  return result;
}

export async function markTransactionReplacementSubmissionUncertain(
  database: SQLiteDatabase,
  input: unknown,
): Promise<TransactionReplacementAttempt> {
  const update = transitionInput(input);
  return updateAttemptState(
    database,
    update,
    "submitting",
    "submission-uncertain",
    {
      submission_uncertain_at: update.updatedAt,
    },
  );
}

export async function markTransactionReplacementSubmitted(
  database: SQLiteDatabase,
  input: unknown,
): Promise<TransactionReplacementAttempt> {
  const update = transitionInput(input);
  return updateAttemptState(database, update, "submitting", "submitted", {
    submitted_at: update.updatedAt,
  });
}

/** Only a receipt with the exact signed child hash reaches a terminal state. */
export async function recordTransactionReplacementReceipt(
  database: SQLiteDatabase,
  input: Readonly<{
    attemptId: unknown;
    expectedUpdatedAt: unknown;
    updatedAt: unknown;
    receipt: TransactionReplacementReceipt;
  }>,
): Promise<TransactionReplacementAttempt> {
  const update = transitionInput({
    attemptId: input.attemptId,
    expectedUpdatedAt: input.expectedUpdatedAt,
    updatedAt: input.updatedAt,
  });
  const receipt = input.receipt;
  if (
    !receipt ||
    !HASH.test(receipt.transactionHash) ||
    !HASH.test(receipt.blockHash) ||
    !QUANTITY.test(receipt.blockNumber) ||
    (receipt.status !== 0 && receipt.status !== 1)
  ) {
    fail("invalid-attempt");
  }
  const current = await readTransactionReplacementAttempt(
    database,
    update.attemptId,
  );
  if (
    current === null ||
    (current.state !== "submitted" &&
      current.state !== "submission-uncertain") ||
    current.updatedAt !== update.expectedUpdatedAt ||
    current.hash !== receipt.transactionHash
  ) {
    fail("attempt-state-conflict");
  }
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const changed = await transaction.runAsync(
      "UPDATE transaction_replacement_attempts SET state = 'confirmed', " +
        "receipt_transaction_hash = $transactionHash, receipt_block_hash = $blockHash, " +
        "receipt_block_number = $blockNumber, receipt_status = $status, updated_at = $updatedAt " +
        "WHERE attempt_id = $attemptId AND state IN ('submitted', 'submission-uncertain') " +
        "AND updated_at = $expectedUpdatedAt",
      {
        $attemptId: update.attemptId,
        $expectedUpdatedAt: update.expectedUpdatedAt,
        $transactionHash: receipt.transactionHash,
        $blockHash: receipt.blockHash,
        $blockNumber: receipt.blockNumber,
        $status: receipt.status,
        $updatedAt: update.updatedAt,
      },
    );
    if (changed.changes !== 1) fail("attempt-version-conflict");
  });
  const result = await readTransactionReplacementAttempt(
    database,
    update.attemptId,
  );
  if (result === null) fail("invalid-attempt");
  return result;
}

/** A safe exact parent receipt proves this child lost the nonce race. */
export async function recordTransactionReplacementOriginalReceipt(
  database: SQLiteDatabase,
  input: Readonly<{
    attemptId: unknown;
    expectedUpdatedAt: unknown;
    updatedAt: unknown;
    receipt: TransactionReplacementReceipt;
  }>,
): Promise<TransactionReplacementAttempt> {
  const update = transitionInput({
    attemptId: input.attemptId,
    expectedUpdatedAt: input.expectedUpdatedAt,
    updatedAt: input.updatedAt,
  });
  const receipt = input.receipt;
  if (
    !receipt ||
    !HASH.test(receipt.transactionHash) ||
    !HASH.test(receipt.blockHash) ||
    !QUANTITY.test(receipt.blockNumber) ||
    (receipt.status !== 0 && receipt.status !== 1)
  ) {
    fail("invalid-attempt");
  }
  const current = await attemptInTransaction(database, update.attemptId);
  if (
    current === null ||
    (current.attempt.state !== "submitted" &&
      current.attempt.state !== "submission-uncertain" &&
      current.attempt.state !== "signed-resolution-required") ||
    current.attempt.updatedAt !== update.expectedUpdatedAt ||
    current.lineage.originalHash !== receipt.transactionHash
  ) {
    fail("attempt-state-conflict");
  }
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const changed = await transaction.runAsync(
      "UPDATE transaction_replacement_attempts SET state = 'original-confirmed', " +
        "receipt_transaction_hash = $transactionHash, receipt_block_hash = $blockHash, " +
        "receipt_block_number = $blockNumber, receipt_status = $status, updated_at = $updatedAt " +
        "WHERE attempt_id = $attemptId AND state IN ('signed-resolution-required', 'submitted', 'submission-uncertain') " +
        "AND updated_at = $expectedUpdatedAt",
      {
        $attemptId: update.attemptId,
        $expectedUpdatedAt: update.expectedUpdatedAt,
        $transactionHash: receipt.transactionHash,
        $blockHash: receipt.blockHash,
        $blockNumber: receipt.blockNumber,
        $status: receipt.status,
        $updatedAt: update.updatedAt,
      },
    );
    if (changed.changes !== 1) fail("attempt-version-conflict");
  });
  const result = await readTransactionReplacementAttempt(
    database,
    update.attemptId,
  );
  if (result === null) fail("invalid-attempt");
  return result;
}

/** Crash recovery never submits or settles; it preserves durable uncertainty. */
export async function recoverRestoredTransactionReplacementAttempts(
  database: SQLiteDatabase,
  nowMs: () => number = Date.now,
): Promise<readonly TransactionReplacementAttempt[]> {
  const recovered: TransactionReplacementAttempt[] = [];
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const rows = await transaction.getAllAsync<AttemptRow>(
      "SELECT attempt_id, lineage_id, replacement_kind, state, config_fingerprint, " +
        "preflight_fingerprint, observed_at, expires_at, candidate_fingerprints_json, candidate_unsigned_transactions_json, " +
        "market_max_base_fee_per_gas, market_max_priority_fee_per_gas, " +
        "replacement_unsigned_transaction, replacement_envelope_fingerprint, raw_transaction, hash, " +
        "submission_started_at, submission_uncertain_at, submission_retry_count, submitted_at, receipt_transaction_hash, " +
        "receipt_block_hash, receipt_block_number, receipt_status, created_at, updated_at " +
        "FROM transaction_replacement_attempts WHERE state IN ('reviewing', 'signed', 'submitting') " +
        "ORDER BY updated_at ASC, attempt_id ASC LIMIT 65",
    );
    if (rows.length > MAX_TRANSACTION_REPLACEMENT_LINEAGES)
      fail("replacement-capacity");
    if (rows.length === 0) return;
    const now = timestamp(nowMs(), "invalid-attempt") as number;
    for (const row of rows) {
      const lineage = await lineageInTransaction(transaction, row.lineage_id);
      if (lineage === null) fail("invalid-attempt");
      const attempt = decodeAttempt(row, lineage);
      const updatedAt = Math.max(now, attempt.updatedAt + 1);
      const next =
        attempt.state === "reviewing"
          ? "interrupted"
          : attempt.state === "signed"
            ? "signed-resolution-required"
            : "submission-uncertain";
      const changed = await transaction.runAsync(
        "UPDATE transaction_replacement_attempts SET state = $state, updated_at = $updatedAt, " +
          "submission_uncertain_at = CASE WHEN $state = 'submission-uncertain' THEN $updatedAt " +
          "ELSE submission_uncertain_at END WHERE attempt_id = $attemptId AND updated_at = $expectedUpdatedAt",
        {
          $attemptId: attempt.attemptId,
          $expectedUpdatedAt: attempt.updatedAt,
          $state: next,
          $updatedAt: updatedAt,
        },
      );
      if (changed.changes !== 1) fail("attempt-version-conflict");
      const stored = await attemptInTransaction(transaction, attempt.attemptId);
      if (stored === null) fail("invalid-attempt");
      recovered.push(stored.attempt);
    }
  });
  return Object.freeze(recovered);
}

/** Dependency-injection seam: application callers never receive SQLite itself. */
export function createTransactionReplacementRepository(
  database: SQLiteDatabase,
) {
  return Object.freeze({
    admitLineage: (input: {
      readonly originalOperationId: unknown;
      readonly createdAt: unknown;
    }) => admitTransactionReplacementLineage(database, input),
    readLineage: (lineageId: unknown) =>
      readTransactionReplacementLineage(database, lineageId),
    readAttempt: (attemptId: unknown) =>
      readTransactionReplacementAttempt(database, attemptId),
    readActiveAttempt: (lineageId: unknown) =>
      readActiveTransactionReplacementAttempt(database, lineageId),
    beginAttempt: (input: {
      readonly attemptId: unknown;
      readonly lineageId: unknown;
      readonly intent: unknown;
      readonly candidateUnsignedTransactions: unknown;
      readonly createdAt: unknown;
      readonly updatedAt: unknown;
    }) => beginTransactionReplacementAttempt(database, input),
    interruptAttempt: (input: unknown) =>
      interruptTransactionReplacementAttempt(database, input),
    discardRecoveredSignedAttempt: (input: unknown) =>
      discardRecoveredSignedTransactionReplacementAttempt(database, input),
    markSignedResolutionRequired: (input: unknown) =>
      requireSignedTransactionReplacementResolution(database, input),
    recordSignedAttempt: (input: {
      readonly attemptId: unknown;
      readonly expectedUpdatedAt: unknown;
      readonly rawTransaction: unknown;
      readonly hash: unknown;
      readonly updatedAt: unknown;
    }) => recordSignedTransactionReplacementAttempt(database, input),
    beginSubmission: (input: unknown) =>
      beginTransactionReplacementSubmission(database, input),
    beginExactRetry: (input: unknown) =>
      beginExactTransactionReplacementRetry(database, input),
    markSubmissionUncertain: (input: unknown) =>
      markTransactionReplacementSubmissionUncertain(database, input),
    markSubmitted: (input: unknown) =>
      markTransactionReplacementSubmitted(database, input),
    recordReceipt: (input: {
      readonly attemptId: unknown;
      readonly expectedUpdatedAt: unknown;
      readonly updatedAt: unknown;
      readonly receipt: TransactionReplacementReceipt;
    }) => recordTransactionReplacementReceipt(database, input),
    recordOriginalReceipt: (input: {
      readonly attemptId: unknown;
      readonly expectedUpdatedAt: unknown;
      readonly updatedAt: unknown;
      readonly receipt: TransactionReplacementReceipt;
    }) => recordTransactionReplacementOriginalReceipt(database, input),
  });
}
