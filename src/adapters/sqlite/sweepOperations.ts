import type { SQLiteDatabase } from "expo-sqlite";
import { keccak256, toUtf8Bytes, Transaction } from "ethers";

import {
  deriveSweepRecovery,
  snapshotSweepEvidence,
  type SweepCall,
  type SweepCallOutboxAssociation,
  type SweepEvidence,
  type SweepReceiptState,
  type SweepRecovery,
} from "../../domain/sweep";
import {
  ERC20_TRANSFER_TRANSACTION_PROFILE,
  NATIVE_TRANSFER_TRANSACTION_PROFILE,
  beginTransactionReviewInTransaction,
  readTransactionOperationInTransaction,
  type BeginTransactionReviewInput,
  type TransactionOperation,
} from "./transactionOperations";

export const MAX_SWEEP_OPERATIONS = 128;
export const MAX_STORED_SWEEP_EVIDENCE_BYTES = 16 * 1024;

/**
 * Migration-owned schema for the public database. Keep the parent and call
 * records RESTRICT-bound to immutable outbox evidence: pruning must first
 * remove only a safely terminal Sweep association through the retention
 * policy below, never silently orphan an uncertain exact hash.
 */
export const CREATE_SWEEP_OPERATION_SCHEMA = `
  CREATE TABLE sweep_operations (
    sweep_id TEXT PRIMARY KEY NOT NULL CHECK (
      length(sweep_id) = 38 AND substr(sweep_id, 1, 6) = 'sweep:' AND
      substr(sweep_id, 7) NOT GLOB '*[^0-9a-f]*'
    ),
    account TEXT NOT NULL CHECK (length(account) = 42),
    chain_id TEXT NOT NULL CHECK (
      substr(chain_id, 1, 7) = 'eip155:' AND length(chain_id) >= 8 AND
      substr(chain_id, 8) NOT GLOB '*[^0-9]*'
    ),
    recipient TEXT NOT NULL CHECK (length(recipient) = 42),
    call_count INTEGER NOT NULL CHECK (call_count >= 1 AND call_count <= 4),
    evidence_fingerprint TEXT NOT NULL CHECK (
      length(evidence_fingerprint) = 66 AND substr(evidence_fingerprint, 1, 2) = '0x' AND
      substr(evidence_fingerprint, 3) NOT GLOB '*[^0-9a-f]*'
    ),
    evidence_json TEXT NOT NULL CHECK (
      length(evidence_json) >= 1 AND length(evidence_json) <= ${MAX_STORED_SWEEP_EVIDENCE_BYTES}
    ),
    config_fingerprint TEXT NOT NULL CHECK (
      length(config_fingerprint) = 66 AND substr(config_fingerprint, 1, 2) = '0x' AND
      substr(config_fingerprint, 3) NOT GLOB '*[^0-9a-f]*'
    ),
    created_at INTEGER NOT NULL CHECK (created_at > 0),
    updated_at INTEGER NOT NULL CHECK (updated_at >= created_at),
    expires_at INTEGER NOT NULL CHECK (expires_at > created_at)
  ) STRICT;

  CREATE TABLE sweep_operation_calls (
    sweep_id TEXT NOT NULL,
    call_index INTEGER NOT NULL CHECK (call_index >= 0 AND call_index < 4),
    call_fingerprint TEXT NOT NULL CHECK (
      length(call_fingerprint) = 66 AND substr(call_fingerprint, 1, 2) = '0x' AND
      substr(call_fingerprint, 3) NOT GLOB '*[^0-9a-f]*'
    ),
    transaction_operation_id TEXT NOT NULL UNIQUE CHECK (
      length(transaction_operation_id) = 37 AND substr(transaction_operation_id, 1, 5) = 'txop:' AND
      substr(transaction_operation_id, 6) NOT GLOB '*[^0-9a-f]*'
    ),
    receipt_transaction_hash TEXT,
    receipt_status TEXT CHECK (receipt_status IN ('0x0', '0x1')),
    receipt_block_number TEXT,
    receipt_block_hash TEXT,
    created_at INTEGER NOT NULL CHECK (created_at > 0),
    updated_at INTEGER NOT NULL CHECK (updated_at >= created_at),
    PRIMARY KEY (sweep_id, call_index),
    FOREIGN KEY (sweep_id) REFERENCES sweep_operations(sweep_id) ON DELETE RESTRICT,
    FOREIGN KEY (transaction_operation_id)
      REFERENCES transaction_operations(operation_id) ON DELETE RESTRICT,
    CHECK (
      (receipt_transaction_hash IS NULL AND receipt_status IS NULL AND
       receipt_block_number IS NULL AND receipt_block_hash IS NULL) OR
      (receipt_transaction_hash IS NOT NULL AND receipt_status IN ('0x0', '0x1') AND
       length(receipt_transaction_hash) = 66 AND substr(receipt_transaction_hash, 1, 2) = '0x' AND
       substr(receipt_transaction_hash, 3) NOT GLOB '*[^0-9a-f]*' AND
       length(receipt_block_number) >= 3 AND length(receipt_block_number) <= 66 AND
       substr(receipt_block_number, 1, 2) = '0x' AND substr(receipt_block_number, 3) NOT GLOB '*[^0-9a-f]*' AND
       (receipt_block_number = '0x0' OR substr(receipt_block_number, 3, 1) <> '0') AND
       length(receipt_block_hash) = 66 AND substr(receipt_block_hash, 1, 2) = '0x' AND
       substr(receipt_block_hash, 3) NOT GLOB '*[^0-9a-f]*')
    )
  ) STRICT;

  CREATE INDEX sweep_operation_calls_recovery
    ON sweep_operation_calls(sweep_id, call_index);
`;

const SWEEP_ID = /^sweep:[0-9a-f]{32}$/u;
const FINGERPRINT = /^0x[0-9a-f]{64}$/u;
const OPERATION_ID = /^txop:[0-9a-f]{32}$/u;
const QUANTITY = /^0x(?:0|[1-9a-f][0-9a-f]*)$/u;

export class SweepOperationError extends Error {
  constructor(readonly code: "invalid" | "capacity" | "changed") {
    super(`Invalid sweep operation: ${code}`);
    this.name = "SweepOperationError";
  }
}

export interface SweepReceiptEvidence {
  readonly transactionHash: `0x${string}`;
  readonly status: "0x0" | "0x1";
  readonly blockNumber: `0x${string}`;
  readonly blockHash: `0x${string}`;
}

export interface SweepOperationCallRecord extends SweepCallOutboxAssociation {
  /** Commits the ordered target, calldata, and value independently of SQLite. */
  readonly callFingerprint: `0x${string}`;
  readonly receiptEvidence: SweepReceiptEvidence | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface SweepOperationRecord {
  readonly sweepId: `sweep:${string}`;
  readonly evidence: SweepEvidence;
  readonly configFingerprint: `0x${string}`;
  readonly createdAt: number;
  readonly updatedAt: number;
  /** The evidence expiry is retained even after a signed receipt is recovered. */
  readonly expiresAtMs: number;
  readonly calls: readonly SweepOperationCallRecord[];
  readonly recovery: SweepRecovery;
}

export interface AdmitSweepOperationInput {
  readonly sweepId: string;
  readonly evidence: unknown;
  readonly configFingerprint: string;
  readonly createdAt: number;
}

export interface AdmitSweepReviewAndCallInput {
  readonly operation: AdmitSweepOperationInput;
  /** A configured-RPC recheck must commit the reviewed parent evidence exactly. */
  readonly review: BeginTransactionReviewInput;
  readonly callIndex: number;
}

export interface SettleSweepCallReceiptInput {
  readonly sweepId: string;
  readonly callIndex: number;
  readonly receipt: SweepReceiptEvidence;
  readonly updatedAt: number;
}

export interface SweepReconciliationCandidate {
  readonly sweepId: `sweep:${string}`;
  readonly callIndex: number;
  readonly operationId: `txop:${string}`;
  readonly transactionHash: `0x${string}`;
  readonly chainId: SweepEvidence["chainId"];
  readonly configFingerprint: `0x${string}`;
  readonly updatedAt: number;
}

interface ParentRow {
  readonly sweep_id: unknown;
  readonly account: unknown;
  readonly chain_id: unknown;
  readonly recipient: unknown;
  readonly call_count: unknown;
  readonly evidence_fingerprint: unknown;
  readonly evidence_json: unknown;
  readonly config_fingerprint: unknown;
  readonly created_at: unknown;
  readonly updated_at: unknown;
  readonly expires_at: unknown;
}

interface CallRow {
  readonly call_index: unknown;
  readonly call_fingerprint: unknown;
  readonly transaction_operation_id: unknown;
  readonly receipt_transaction_hash: unknown;
  readonly receipt_status: unknown;
  readonly receipt_block_number: unknown;
  readonly receipt_block_hash: unknown;
  readonly created_at: unknown;
  readonly updated_at: unknown;
}

function fail(code: SweepOperationError["code"]): never {
  throw new SweepOperationError(code);
}

function timestamp(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) <= 0) fail("invalid");
  return value as number;
}

function sweepId(value: unknown): `sweep:${string}` {
  if (typeof value !== "string" || !SWEEP_ID.test(value)) fail("invalid");
  return value as `sweep:${string}`;
}

function operationId(value: unknown): `txop:${string}` {
  if (typeof value !== "string" || !OPERATION_ID.test(value)) fail("invalid");
  return value as `txop:${string}`;
}

function fingerprint(value: unknown): `0x${string}` {
  if (typeof value !== "string" || !FINGERPRINT.test(value)) fail("invalid");
  return value as `0x${string}`;
}

function callIndex(value: unknown, count: number): number {
  if (
    !Number.isSafeInteger(value) ||
    (value as number) < 0 ||
    (value as number) >= count
  ) {
    fail("invalid");
  }
  return value as number;
}

function canonicalQuantity(value: unknown): `0x${string}` {
  if (typeof value !== "string" || !QUANTITY.test(value)) fail("invalid");
  return value as `0x${string}`;
}

function callFingerprint(call: SweepCall): `0x${string}` {
  return keccak256(
    toUtf8Bytes(
      [
        "wren.sweep.call.v1",
        call.index.toString(),
        call.kind,
        call.to,
        call.data,
        call.value.toString(),
      ].join("\u0000"),
    ),
  ) as `0x${string}`;
}

type EvidenceWire = Readonly<{
  kind: "sweep-evidence";
  schemaVersion: number;
  account: string;
  chainId: string;
  recipient: string;
  tokens: readonly Readonly<{
    readonly address: string;
    readonly balance: string;
  }>[];
  native: Readonly<{
    readonly selected: boolean;
    readonly balance: string;
    readonly value: string;
  }>;
  fees: readonly Readonly<{
    readonly executionMaximumFee: string;
    readonly l1Fee: string;
    readonly maximumFee: string;
  }>[];
  maximumFee: string;
  observedAtMs: number;
  expiresAtMs: number;
  calls: readonly Readonly<{
    readonly index: number;
    readonly kind: "erc20-transfer" | "native-transfer";
    readonly to: string;
    readonly data: `0x${string}`;
    readonly value: string;
  }>[];
  execution: "sequential-non-atomic";
  fingerprint: `0x${string}`;
}>;

function evidenceWire(evidence: SweepEvidence): EvidenceWire {
  return {
    kind: evidence.kind,
    schemaVersion: evidence.schemaVersion,
    account: evidence.account,
    chainId: evidence.chainId,
    recipient: evidence.recipient,
    tokens: evidence.tokens.map((token) => ({
      address: token.address,
      balance: token.balance.toString(),
    })),
    native: {
      selected: evidence.native.selected,
      balance: evidence.native.balance.toString(),
      value: evidence.native.value.toString(),
    },
    fees: evidence.fees.map((fee) => ({
      executionMaximumFee: fee.executionMaximumFee.toString(),
      l1Fee: fee.l1Fee.toString(),
      maximumFee: fee.maximumFee.toString(),
    })),
    maximumFee: evidence.maximumFee.toString(),
    observedAtMs: evidence.observedAtMs,
    expiresAtMs: evidence.expiresAtMs,
    calls: evidence.calls.map((call) => ({
      index: call.index,
      kind: call.kind,
      to: call.to,
      data: call.data,
      value: call.value.toString(),
    })),
    execution: evidence.execution,
    fingerprint: evidence.fingerprint,
  };
}

function decimal(value: unknown): bigint {
  if (typeof value !== "string" || !/^(?:0|[1-9][0-9]{0,77})$/u.test(value)) {
    fail("invalid");
  }
  return BigInt(value);
}

function encodeEvidence(evidence: SweepEvidence): string {
  const encoded = JSON.stringify(evidenceWire(evidence));
  if (
    new TextEncoder().encode(encoded).byteLength >
    MAX_STORED_SWEEP_EVIDENCE_BYTES
  )
    fail("invalid");
  return encoded;
}

function decodeEvidence(value: unknown): SweepEvidence {
  if (
    typeof value !== "string" ||
    new TextEncoder().encode(value).byteLength > MAX_STORED_SWEEP_EVIDENCE_BYTES
  ) {
    fail("invalid");
  }
  let wire: EvidenceWire;
  try {
    wire = JSON.parse(value) as EvidenceWire;
  } catch {
    fail("invalid");
  }
  try {
    const evidence = snapshotSweepEvidence({
      ...wire,
      tokens: wire.tokens.map((token) => ({
        address: token.address,
        balance: decimal(token.balance),
      })),
      native: {
        selected: wire.native.selected,
        balance: decimal(wire.native.balance),
        value: decimal(wire.native.value),
      },
      fees: wire.fees.map((fee) => ({
        executionMaximumFee: decimal(fee.executionMaximumFee),
        l1Fee: decimal(fee.l1Fee),
        maximumFee: decimal(fee.maximumFee),
      })),
      maximumFee: decimal(wire.maximumFee),
      calls: wire.calls.map((call) => ({
        ...call,
        value: decimal(call.value),
      })),
    });
    if (encodeEvidence(evidence) !== value) fail("invalid");
    return evidence;
  } catch (error) {
    if (error instanceof SweepOperationError) throw error;
    fail("invalid");
  }
}

function parentFrom(
  row: ParentRow,
): Omit<SweepOperationRecord, "calls" | "recovery"> {
  const evidence = decodeEvidence(row.evidence_json);
  const createdAt = timestamp(row.created_at);
  const updatedAt = timestamp(row.updated_at);
  const expiresAtMs = timestamp(row.expires_at);
  if (
    updatedAt < createdAt ||
    expiresAtMs !== evidence.expiresAtMs ||
    row.account !== evidence.account ||
    row.chain_id !== evidence.chainId ||
    row.recipient !== evidence.recipient ||
    row.call_count !== evidence.calls.length ||
    row.evidence_fingerprint !== evidence.fingerprint
  ) {
    fail("invalid");
  }
  return Object.freeze({
    sweepId: sweepId(row.sweep_id),
    evidence,
    configFingerprint: fingerprint(row.config_fingerprint),
    createdAt,
    updatedAt,
    expiresAtMs,
  });
}

async function parents(
  database: SQLiteDatabase,
): Promise<readonly Omit<SweepOperationRecord, "calls" | "recovery">[]> {
  const rows = await database.getAllAsync<ParentRow>(
    `SELECT sweep_id, account, chain_id, recipient, call_count,
            evidence_fingerprint, evidence_json, config_fingerprint,
            created_at, updated_at, expires_at
       FROM sweep_operations
      ORDER BY created_at ASC, sweep_id ASC
      LIMIT ${MAX_SWEEP_OPERATIONS + 1}`,
  );
  if (rows.length > MAX_SWEEP_OPERATIONS) fail("capacity");
  const result = rows.map(parentFrom);
  if (new Set(result.map((parent) => parent.sweepId)).size !== result.length)
    fail("invalid");
  return Object.freeze(result);
}

async function calls(
  database: SQLiteDatabase,
  parent: Omit<SweepOperationRecord, "calls" | "recovery">,
): Promise<readonly SweepOperationCallRecord[]> {
  const rows = await database.getAllAsync<CallRow>(
    `SELECT call_index, call_fingerprint, transaction_operation_id,
            receipt_transaction_hash, receipt_status, receipt_block_number,
            receipt_block_hash, created_at, updated_at
       FROM sweep_operation_calls
      WHERE sweep_id = $sweepId
      ORDER BY call_index ASC`,
    { $sweepId: parent.sweepId },
  );
  if (rows.length > parent.evidence.calls.length) fail("invalid");
  const result: SweepOperationCallRecord[] = [];
  for (const [position, row] of rows.entries()) {
    const index = callIndex(row.call_index, parent.evidence.calls.length);
    const call = parent.evidence.calls[index];
    if (
      !call ||
      index !== position ||
      fingerprint(row.call_fingerprint) !== callFingerprint(call)
    )
      fail("invalid");
    const txOperation = await readTransactionOperationInTransaction(
      database,
      operationId(row.transaction_operation_id),
    );
    if (!txOperation) fail("invalid");
    assertOperationMatchesCall(parent, call, txOperation);
    const createdAt = timestamp(row.created_at);
    const updatedAt = timestamp(row.updated_at);
    if (updatedAt < createdAt) fail("invalid");
    const receipt = receiptFrom(row, txOperation);
    const receiptState: SweepReceiptState =
      receipt === null
        ? "not-observed"
        : receipt.status === "0x1"
          ? "succeeded"
          : "reverted";
    result.push(
      Object.freeze({
        index,
        operationId: txOperation.operationId,
        state: txOperation.state,
        transactionHash: txOperation.hash,
        receipt: receiptState,
        callFingerprint: callFingerprint(call),
        receiptEvidence: receipt,
        createdAt,
        updatedAt,
      }),
    );
  }
  return Object.freeze(result);
}

function receiptFrom(
  row: CallRow,
  operation: TransactionOperation,
): SweepReceiptEvidence | null {
  const values = [
    row.receipt_transaction_hash,
    row.receipt_status,
    row.receipt_block_number,
    row.receipt_block_hash,
  ];
  if (values.every((value) => value === null)) return null;
  if (values.some((value) => value === null)) fail("invalid");
  if (
    operation.state !== "submitted" ||
    operation.hash === null ||
    row.receipt_transaction_hash !== operation.hash ||
    (row.receipt_status !== "0x0" && row.receipt_status !== "0x1")
  ) {
    fail("invalid");
  }
  return Object.freeze({
    transactionHash: fingerprint(row.receipt_transaction_hash),
    status: row.receipt_status,
    blockNumber: canonicalQuantity(row.receipt_block_number),
    blockHash: fingerprint(row.receipt_block_hash),
  });
}

function assertOperationMatchesCall(
  parent: Omit<SweepOperationRecord, "calls" | "recovery">,
  call: SweepCall,
  operation: TransactionOperation,
): void {
  const expectedProfile =
    call.kind === "erc20-transfer"
      ? ERC20_TRANSFER_TRANSACTION_PROFILE
      : NATIVE_TRANSFER_TRANSACTION_PROFILE;
  if (
    operation.profile !== expectedProfile ||
    operation.chainId !== parent.evidence.chainId ||
    operation.configFingerprint !== parent.configFingerprint ||
    operation.preflightFingerprint !== parent.evidence.fingerprint ||
    operation.signerAddress !== parent.evidence.account
  ) {
    fail("invalid");
  }
  let transaction: Transaction;
  try {
    transaction = Transaction.from(operation.unsignedTransaction);
  } catch {
    fail("invalid");
  }
  if (
    transaction.to !== call.to ||
    transaction.data !== call.data ||
    transaction.value !== call.value
  ) {
    fail("invalid");
  }
}

function sameParent(
  existing: Omit<SweepOperationRecord, "calls" | "recovery">,
  input: AdmitSweepOperationInput,
): boolean {
  let evidence: SweepEvidence;
  try {
    evidence = snapshotSweepEvidence(input.evidence);
  } catch {
    fail("invalid");
  }
  return (
    existing.sweepId === sweepId(input.sweepId) &&
    existing.evidence.fingerprint === evidence.fingerprint &&
    existing.configFingerprint === fingerprint(input.configFingerprint) &&
    existing.createdAt === timestamp(input.createdAt)
  );
}

function recoveryOf(
  evidence: SweepEvidence,
  associations: readonly SweepOperationCallRecord[],
): SweepRecovery {
  return deriveSweepRecovery(
    evidence,
    associations.map((association) => ({
      index: association.index,
      operationId: association.operationId,
      state: association.state,
      transactionHash: association.transactionHash,
      receipt: association.receipt,
    })),
  );
}

function isTransactionOperationCapacityError(error: unknown): boolean {
  return (
    error instanceof Error &&
    error.message === "Transaction operation capacity reached"
  );
}

function compareRetentionAge(
  left: SweepOperationRecord,
  right: SweepOperationRecord,
): number {
  return (
    left.updatedAt - right.updatedAt ||
    left.createdAt - right.createdAt ||
    (left.sweepId < right.sweepId ? -1 : left.sweepId > right.sweepId ? 1 : 0)
  );
}

/**
 * Releases only receipt-proven terminal Sweep associations. The shared
 * transaction outbox remains Activity history and owns its own later pruning.
 * Active reviews, signed bytes, uncertain submissions, and submitted hashes
 * without exact receipt evidence are never candidates.
 */
async function pruneTerminalSweepOperationsInTransaction(
  database: SQLiteDatabase,
  input: Readonly<{
    readonly minimumRemovals?: number;
    readonly requiredCapacity?: number;
  }> = {},
): Promise<void> {
  const minimumRemovals = input.minimumRemovals ?? 0;
  const requiredCapacity = input.requiredCapacity ?? 0;
  if (
    !Number.isSafeInteger(minimumRemovals) ||
    minimumRemovals < 0 ||
    minimumRemovals > MAX_SWEEP_OPERATIONS ||
    !Number.isSafeInteger(requiredCapacity) ||
    requiredCapacity < 0 ||
    requiredCapacity > MAX_SWEEP_OPERATIONS ||
    (minimumRemovals === 0 && requiredCapacity === 0)
  ) {
    fail("invalid");
  }
  const all = await parents(database);
  const removalCount = Math.max(
    minimumRemovals,
    all.length - MAX_SWEEP_OPERATIONS + requiredCapacity,
  );
  if (removalCount === 0) return;
  const candidateRows = await database.getAllAsync<{
    readonly sweep_id: unknown;
  }>(
    `SELECT operation.sweep_id
       FROM sweep_operations AS operation
      WHERE EXISTS (
              SELECT 1 FROM sweep_operation_calls AS call
               WHERE call.sweep_id = operation.sweep_id
            )
        AND NOT EXISTS (
              SELECT 1 FROM sweep_operation_calls AS call
               WHERE call.sweep_id = operation.sweep_id
                 AND (call.receipt_transaction_hash IS NULL OR
                      call.receipt_status IS NULL OR
                      call.receipt_block_number IS NULL OR
                      call.receipt_block_hash IS NULL)
            )
        AND (
              EXISTS (
                SELECT 1 FROM sweep_operation_calls AS call
                 WHERE call.sweep_id = operation.sweep_id
                   AND call.receipt_status = '0x0'
              ) OR (
                (SELECT count(*) FROM sweep_operation_calls AS call
                  WHERE call.sweep_id = operation.sweep_id) = operation.call_count
                AND NOT EXISTS (
                  SELECT 1 FROM sweep_operation_calls AS call
                   WHERE call.sweep_id = operation.sweep_id
                     AND call.receipt_status <> '0x1'
                )
              )
            )
      ORDER BY operation.updated_at ASC, operation.created_at ASC,
               operation.sweep_id ASC
      LIMIT ${removalCount}`,
  );
  const candidates: SweepOperationRecord[] = [];
  for (const row of candidateRows) {
    const id = sweepId(row.sweep_id);
    const parent = all.find((candidate) => candidate.sweepId === id);
    if (!parent) fail("invalid");
    const associations = await calls(database, parent);
    const operation = Object.freeze({
      ...parent,
      calls: associations,
      recovery: recoveryOf(parent.evidence, associations),
    });
    if (
      operation.recovery.status !== "completed" &&
      operation.recovery.status !== "confirmed-reverted"
    ) {
      fail("invalid");
    }
    candidates.push(operation);
  }
  candidates.sort(compareRetentionAge);
  for (const operation of candidates) {
    const associations = await database.runAsync(
      "DELETE FROM sweep_operation_calls WHERE sweep_id = $sweepId",
      { $sweepId: operation.sweepId },
    );
    if (associations.changes !== operation.calls.length) fail("changed");
    const parent = await database.runAsync(
      `DELETE FROM sweep_operations
        WHERE sweep_id = $sweepId AND updated_at = $updatedAt`,
      {
        $sweepId: operation.sweepId,
        $updatedAt: operation.updatedAt,
      },
    );
    if (parent.changes !== 1) fail("changed");
  }
}

export async function admitSweepOperationInTransaction(
  database: SQLiteDatabase,
  input: AdmitSweepOperationInput,
): Promise<Omit<SweepOperationRecord, "calls" | "recovery">> {
  let evidence: SweepEvidence;
  try {
    evidence = snapshotSweepEvidence(input.evidence);
  } catch {
    fail("invalid");
  }
  const candidate = Object.freeze({
    sweepId: sweepId(input.sweepId),
    evidence,
    configFingerprint: fingerprint(input.configFingerprint),
    createdAt: timestamp(input.createdAt),
  });
  if (candidate.createdAt >= evidence.expiresAtMs) fail("changed");
  const existing = (await parents(database)).find(
    (parent) => parent.sweepId === candidate.sweepId,
  );
  if (existing) {
    if (!sameParent(existing, input)) fail("changed");
    return existing;
  }
  await pruneTerminalSweepOperationsInTransaction(database, {
    requiredCapacity: 1,
  });
  if ((await parents(database)).length >= MAX_SWEEP_OPERATIONS)
    fail("capacity");
  const result = await database.runAsync(
    `INSERT INTO sweep_operations (
       sweep_id, account, chain_id, recipient, call_count, evidence_fingerprint,
       evidence_json, config_fingerprint, created_at, updated_at, expires_at
     ) VALUES (
       $sweepId, $account, $chainId, $recipient, $callCount, $evidenceFingerprint,
       $evidenceJson, $configFingerprint, $createdAt, $updatedAt, $expiresAt
     )`,
    {
      $sweepId: candidate.sweepId,
      $account: evidence.account,
      $chainId: evidence.chainId,
      $recipient: evidence.recipient,
      $callCount: evidence.calls.length,
      $evidenceFingerprint: evidence.fingerprint,
      $evidenceJson: encodeEvidence(evidence),
      $configFingerprint: candidate.configFingerprint,
      $createdAt: candidate.createdAt,
      $updatedAt: candidate.createdAt,
      $expiresAt: evidence.expiresAtMs,
    },
  );
  if (result.changes !== 1) fail("invalid");
  const persisted = (await parents(database)).find(
    (parent) => parent.sweepId === candidate.sweepId,
  );
  if (!persisted || !sameParent(persisted, input)) fail("invalid");
  return persisted;
}

export async function admitSweepOperation(
  database: SQLiteDatabase,
  input: AdmitSweepOperationInput,
): Promise<SweepOperationRecord> {
  let persisted: SweepOperationRecord | undefined;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const parent = await admitSweepOperationInTransaction(transaction, input);
    const associations = await calls(transaction, parent);
    persisted = Object.freeze({
      ...parent,
      calls: associations,
      recovery: recoveryOf(parent.evidence, associations),
    });
  });
  if (!persisted) fail("invalid");
  return persisted;
}

async function appendSweepCallOperationInTransaction(
  database: SQLiteDatabase,
  parent: Omit<SweepOperationRecord, "calls" | "recovery">,
  review: BeginTransactionReviewInput,
  indexCandidate: number,
): Promise<SweepOperationCallRecord> {
  const index = callIndex(indexCandidate, parent.evidence.calls.length);
  const call = parent.evidence.calls[index];
  if (
    !call ||
    timestamp(review.createdAt) < parent.createdAt ||
    timestamp(review.createdAt) >= parent.expiresAtMs
  )
    fail("changed");
  const associations = await calls(database, parent);
  const existing = associations[index];
  if (existing) {
    if (existing.operationId !== operationId(review.operationId))
      fail("changed");
    return existing;
  }
  if (
    associations.length !== index ||
    associations.some((association) => association.receipt !== "succeeded")
  ) {
    fail("changed");
  }
  const outbox = await readTransactionOperationInTransaction(
    database,
    review.operationId,
  );
  if (!outbox) fail("invalid");
  assertOperationMatchesCall(parent, call, outbox);
  if (outbox.state !== "reviewing") fail("changed");
  const now = timestamp(review.updatedAt);
  if (now !== timestamp(review.createdAt)) fail("invalid");
  const inserted = await database.runAsync(
    `INSERT INTO sweep_operation_calls (
       sweep_id, call_index, call_fingerprint, transaction_operation_id,
       receipt_transaction_hash, receipt_status, receipt_block_number,
       receipt_block_hash, created_at, updated_at
     ) VALUES (
       $sweepId, $callIndex, $callFingerprint, $transactionOperationId,
       NULL, NULL, NULL, NULL, $createdAt, $updatedAt
     )`,
    {
      $sweepId: parent.sweepId,
      $callIndex: index,
      $callFingerprint: callFingerprint(call),
      $transactionOperationId: outbox.operationId,
      $createdAt: now,
      $updatedAt: now,
    },
  );
  if (inserted.changes !== 1) fail("invalid");
  if (now > parent.updatedAt) {
    const parentUpdated = await database.runAsync(
      `UPDATE sweep_operations SET updated_at = $updatedAt
        WHERE sweep_id = $sweepId AND updated_at = $expectedUpdatedAt`,
      {
        $sweepId: parent.sweepId,
        $expectedUpdatedAt: parent.updatedAt,
        $updatedAt: now,
      },
    );
    if (parentUpdated.changes !== 1) fail("changed");
  }
  const persisted = (await calls(database, parent))[index];
  if (!persisted || persisted.operationId !== outbox.operationId)
    fail("invalid");
  return persisted;
}

/**
 * The native boundary is preceded by a single commit containing the parent,
 * reviewing outbox row, and its immutable ordered-call association.
 */
export async function admitSweepReviewAndCall(
  database: SQLiteDatabase,
  input: AdmitSweepReviewAndCallInput,
): Promise<
  Readonly<{
    readonly sweep: SweepOperationRecord;
    readonly review: TransactionOperation;
    readonly call: SweepOperationCallRecord;
  }>
> {
  let persisted:
    | Readonly<{
        readonly sweep: SweepOperationRecord;
        readonly review: TransactionOperation;
        readonly call: SweepOperationCallRecord;
      }>
    | undefined;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const parent = await admitSweepOperationInTransaction(
      transaction,
      input.operation,
    );
    let review: TransactionOperation;
    try {
      review = await beginTransactionReviewInTransaction(
        transaction,
        input.review,
      );
    } catch (error) {
      if (!isTransactionOperationCapacityError(error)) throw error;
      // The shared outbox has already pruned every unprotected row it safely
      // can. Release exactly one oldest receipt-proven Sweep grouping, then
      // retry once in this same exclusive transaction. Every other error and
      // a second capacity failure propagate without weakening authority.
      await pruneTerminalSweepOperationsInTransaction(transaction, {
        minimumRemovals: 1,
      });
      review = await beginTransactionReviewInTransaction(
        transaction,
        input.review,
      );
    }
    const call = await appendSweepCallOperationInTransaction(
      transaction,
      parent,
      input.review,
      input.callIndex,
    );
    const refreshedParent = (await parents(transaction)).find(
      (item) => item.sweepId === parent.sweepId,
    );
    if (!refreshedParent) fail("invalid");
    const associations = await calls(transaction, refreshedParent);
    persisted = Object.freeze({
      sweep: Object.freeze({
        ...refreshedParent,
        calls: associations,
        recovery: recoveryOf(refreshedParent.evidence, associations),
      }),
      review,
      call,
    });
  });
  if (!persisted) fail("invalid");
  return persisted;
}

async function readSweepSnapshot(
  database: SQLiteDatabase,
  matches: (
    parent: Omit<SweepOperationRecord, "calls" | "recovery">,
  ) => boolean,
): Promise<SweepOperationRecord | null> {
  let persisted: SweepOperationRecord | null = null;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const parent = (await parents(transaction)).findLast(matches);
    if (!parent) return;
    const associations = await calls(transaction, parent);
    persisted = Object.freeze({
      ...parent,
      calls: associations,
      recovery: recoveryOf(parent.evidence, associations),
    });
  });
  return persisted;
}

export async function readSweepOperation(
  database: SQLiteDatabase,
  candidate: string,
): Promise<SweepOperationRecord | null> {
  const id = sweepId(candidate);
  return readSweepSnapshot(database, (parent) => parent.sweepId === id);
}

export async function isSweepCallOperation(
  database: SQLiteDatabase,
  candidate: string,
): Promise<boolean> {
  const row = await database.getFirstAsync<{ readonly present: number }>(
    `SELECT 1 AS present FROM sweep_operation_calls
     WHERE transaction_operation_id = $operationId`,
    { $operationId: operationId(candidate) },
  );
  return row != null;
}

export async function readLatestSweepOperation(
  database: SQLiteDatabase,
  account: string,
  chainId: SweepEvidence["chainId"],
): Promise<SweepOperationRecord | null> {
  return readSweepSnapshot(
    database,
    ({ evidence }) =>
      evidence.account === account && evidence.chainId === chainId,
  );
}

/**
 * Migration-only integrity seam.  It deliberately reuses the same bounded
 * parent/call decoders as the runtime repository and does not begin a nested
 * transaction or write expiry/recovery state.
 */
export async function validateSweepOperationsInTransaction(
  database: SQLiteDatabase,
): Promise<void> {
  for (const parent of await parents(database)) {
    const associations = await calls(database, parent);
    // Deriving the recovery record binds the decoded ordered associations to
    // the immutable evidence too; it is pure and intentionally discarded.
    recoveryOf(parent.evidence, associations);
  }
}

export async function listSweepReconciliationCandidates(
  database: SQLiteDatabase,
  sweepId?: SweepOperationRecord["sweepId"],
): Promise<readonly SweepReconciliationCandidate[]> {
  const result: SweepReconciliationCandidate[] = [];
  await database.withExclusiveTransactionAsync(async (transaction) => {
    for (const parent of await parents(transaction)) {
      if (sweepId !== undefined && parent.sweepId !== sweepId) continue;
      for (const association of await calls(transaction, parent)) {
        if (
          association.receiptEvidence !== null ||
          association.transactionHash === null ||
          !["submitting", "submission-uncertain", "submitted"].includes(
            association.state,
          )
        ) {
          continue;
        }
        result.push(
          Object.freeze({
            sweepId: parent.sweepId,
            callIndex: association.index,
            operationId: association.operationId,
            transactionHash: association.transactionHash,
            chainId: parent.evidence.chainId,
            configFingerprint: parent.configFingerprint,
            updatedAt: association.updatedAt,
          }),
        );
      }
    }
  });
  return Object.freeze(result);
}

/** Records one exact configured-RPC receipt once; it never starts the suffix. */
export async function settleSweepCallReceipt(
  database: SQLiteDatabase,
  input: SettleSweepCallReceiptInput,
): Promise<SweepOperationCallRecord> {
  const id = sweepId(input.sweepId);
  const receipt = Object.freeze({
    transactionHash: fingerprint(input.receipt.transactionHash),
    status:
      input.receipt.status === "0x0" || input.receipt.status === "0x1"
        ? input.receipt.status
        : fail("invalid"),
    blockNumber: canonicalQuantity(input.receipt.blockNumber),
    blockHash: fingerprint(input.receipt.blockHash),
  });
  const requestedUpdatedAt = timestamp(input.updatedAt);
  let persisted: SweepOperationCallRecord | undefined;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const parent = (await parents(transaction)).find(
      (item) => item.sweepId === id,
    );
    if (!parent) fail("invalid");
    const index = callIndex(input.callIndex, parent.evidence.calls.length);
    const current = (await calls(transaction, parent))[index];
    if (!current) fail("invalid");
    if (current.receiptEvidence !== null) {
      if (
        current.receiptEvidence.transactionHash !== receipt.transactionHash ||
        current.receiptEvidence.status !== receipt.status ||
        current.receiptEvidence.blockNumber !== receipt.blockNumber ||
        current.receiptEvidence.blockHash !== receipt.blockHash
      ) {
        fail("changed");
      }
      persisted = current;
      return;
    }
    if (
      current.transactionHash === null ||
      current.transactionHash !== receipt.transactionHash ||
      requestedUpdatedAt <= current.updatedAt
    ) {
      fail("changed");
    }
    const operation = await readTransactionOperationInTransaction(
      transaction,
      current.operationId,
    );
    if (
      !operation ||
      operation.hash !== receipt.transactionHash ||
      !["submitting", "submission-uncertain", "submitted"].includes(
        operation.state,
      )
    ) {
      fail("changed");
    }
    const settledAt = Math.max(requestedUpdatedAt, operation.updatedAt + 1);
    if (!Number.isSafeInteger(settledAt)) fail("invalid");
    if (operation.state !== "submitted") {
      // An exact canonical receipt is stronger evidence than a local transport
      // timeout. The shared outbox has no in-transaction receipt settlement
      // primitive, so this narrow CAS is restricted to an already-associated
      // Sweep hash and happens atomically with its receipt evidence below.
      const submitted = await transaction.runAsync(
        `UPDATE transaction_operations
            SET state = 'submitted', updated_at = $updatedAt
          WHERE operation_id = $operationId
            AND state IN ('submitting', 'submission-uncertain')
            AND hash = $transactionHash AND updated_at = $expectedUpdatedAt`,
        {
          $operationId: operation.operationId,
          $transactionHash: receipt.transactionHash,
          $expectedUpdatedAt: operation.updatedAt,
          $updatedAt: settledAt,
        },
      );
      if (submitted.changes !== 1) fail("changed");
    }
    const changed = await transaction.runAsync(
      `UPDATE sweep_operation_calls
          SET receipt_transaction_hash = $transactionHash,
              receipt_status = $status,
              receipt_block_number = $blockNumber,
              receipt_block_hash = $blockHash,
              updated_at = $updatedAt
        WHERE sweep_id = $sweepId AND call_index = $callIndex
          AND receipt_transaction_hash IS NULL AND receipt_status IS NULL
          AND receipt_block_number IS NULL AND receipt_block_hash IS NULL
          AND updated_at = $expectedUpdatedAt`,
      {
        $transactionHash: receipt.transactionHash,
        $status: receipt.status,
        $blockNumber: receipt.blockNumber,
        $blockHash: receipt.blockHash,
        $updatedAt: settledAt,
        $sweepId: id,
        $callIndex: index,
        $expectedUpdatedAt: current.updatedAt,
      },
    );
    if (changed.changes !== 1) fail("changed");
    if (settledAt > parent.updatedAt) {
      const parentUpdated = await transaction.runAsync(
        `UPDATE sweep_operations SET updated_at = $updatedAt
          WHERE sweep_id = $sweepId AND updated_at = $expectedUpdatedAt`,
        {
          $sweepId: parent.sweepId,
          $expectedUpdatedAt: parent.updatedAt,
          $updatedAt: settledAt,
        },
      );
      if (parentUpdated.changes !== 1) fail("changed");
    }
    const after = (await calls(transaction, parent))[index];
    if (!after || after.receiptEvidence === null) fail("invalid");
    persisted = after;
  });
  if (!persisted) fail("invalid");
  return persisted;
}
