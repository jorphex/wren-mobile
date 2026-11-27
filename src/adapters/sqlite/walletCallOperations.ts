import type { SQLiteDatabase } from "expo-sqlite";

import {
  createWalletCallOperationRecord,
  revalidateWalletCallOperationScope,
  type WalletCallDurableStatusCode,
  type WalletCallOnchainStatusCode,
  type WalletCallOperationRecord,
  walletCallOperationStatusResult,
  type WalletCallOperationStatusResult,
  type WalletCallReceipt,
} from "../../domain/walletCallReceipt";
import {
  createWalletCallStatusScope,
  sameWalletCallStatusScope,
  type WalletCallStatusScope,
} from "../../domain/walletCallStatus";
import type { RpcReferenceBlock } from "../../ports/rpc";
import {
  revalidateTransactionOperation,
  type TransactionOperationRow,
} from "./transactionOperations";

export const MAX_WALLET_CALL_OPERATIONS = 256;
export const MAX_WALLET_CALL_OPERATIONS_PER_APP_SENDER = 32;

export interface AdmitWalletCallBundleInput {
  readonly scope: WalletCallStatusScope;
  readonly requestedId?: string;
  readonly callCount: number;
  readonly nowSeconds: number;
  readonly randomBytes: (length: number) => Promise<Uint8Array>;
}

export type AdmitWalletCallBundleResult =
  | {
      readonly state: "admitted";
      readonly status: WalletCallOperationStatusResult;
    }
  | { readonly state: "duplicate" }
  | { readonly state: "capacity" }
  | { readonly state: "unavailable" };

export interface AttachWalletCallOperationInput {
  readonly scope: WalletCallStatusScope;
  readonly id: string;
  readonly callIndex: number;
  readonly operationId: string;
  readonly nowSeconds: number;
}

export type AttachWalletCallOperationResult =
  | { readonly state: "attached" }
  | { readonly state: "duplicate" }
  | { readonly state: "conflict" }
  | { readonly state: "unknown" }
  | { readonly state: "unavailable" };

export interface WalletCallReconciliationCandidate {
  readonly scope: WalletCallStatusScope;
  readonly id: string;
  readonly callCount: number;
  readonly operations: readonly {
    readonly callIndex: number;
    readonly operationId: string;
    readonly hash: `0x${string}`;
    readonly rpcReference?: RpcReferenceBlock;
    readonly state:
      "signed" | "submitting" | "submission-uncertain" | "submitted";
  }[];
}

export interface SettleWalletCallOperationInput {
  readonly scope: WalletCallStatusScope;
  readonly id: string;
  readonly status: 400 | WalletCallOnchainStatusCode;
  readonly receipts?: readonly WalletCallReceipt[];
  readonly nowSeconds: number;
}

interface BundleRow {
  readonly id: unknown;
  readonly topic: unknown;
  readonly account: unknown;
  readonly chain_id: unknown;
  readonly authority_expires_at: unknown;
  readonly call_count: unknown;
  readonly status: unknown;
  readonly created_at: unknown;
  readonly updated_at: unknown;
  readonly expires_at: unknown;
}

interface ReceiptRow {
  readonly receipt_index: unknown;
  readonly status: unknown;
  readonly block_hash: unknown;
  readonly block_number: unknown;
  readonly gas_used: unknown;
  readonly transaction_hash: unknown;
  readonly logs: WalletCallReceipt["logs"];
}

interface ReceiptLogRow {
  readonly log_index: unknown;
  readonly address: unknown;
  readonly data: unknown;
}

interface ReceiptLogTopicRow {
  readonly topic_index: unknown;
  readonly topic_value: unknown;
}

interface AttachedOperationRow extends TransactionOperationRow {
  readonly call_index: unknown;
}

function invalid(message: string): never {
  throw new Error(`Invalid wallet call operation: ${message}`);
}

function validClock(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function randomId(bytes: Uint8Array): string {
  if (!(bytes instanceof Uint8Array) || bytes.length !== 32)
    invalid("random source");
  return `0x${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

function scopeFrom(
  candidate: WalletCallStatusScope,
  nowSeconds: number,
  requireLiveAuthority = false,
): WalletCallStatusScope {
  return requireLiveAuthority
    ? createWalletCallStatusScope({ ...candidate }, nowSeconds)
    : revalidateWalletCallOperationScope({ ...candidate });
}

function recordFrom(
  row: BundleRow,
  receipts: readonly ReceiptRow[],
): WalletCallOperationRecord {
  const sorted = [...receipts].sort(
    (left, right) => Number(left.receipt_index) - Number(right.receipt_index),
  );
  if (sorted.some((row, index) => row.receipt_index !== index))
    invalid("receipt order");
  return createWalletCallOperationRecord({
    id: row.id,
    topic: row.topic,
    account: row.account,
    chainId: row.chain_id,
    authorityExpiresAt: row.authority_expires_at,
    callCount: row.call_count,
    status: row.status,
    receipts: sorted.map((receipt) => ({
      status: receipt.status,
      logs: receipt.logs,
      blockHash: receipt.block_hash,
      blockNumber: receipt.block_number,
      gasUsed: receipt.gas_used,
      transactionHash: receipt.transaction_hash,
    })),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    expiresAt: row.expires_at,
  });
}

async function readReceipts(
  database: SQLiteDatabase,
  scope: WalletCallStatusScope,
  id: string,
): Promise<readonly ReceiptRow[]> {
  const receipts = await database.getAllAsync<Omit<ReceiptRow, "logs">>(
    `SELECT receipt_index, status, block_hash, block_number, gas_used, transaction_hash
     FROM wallet_call_receipts
     WHERE topic = $topic AND account = $account AND chain_id = $chainId AND id = $id
     ORDER BY receipt_index ASC`,
    {
      $topic: scope.topic,
      $account: scope.account,
      $chainId: scope.chainId,
      $id: id,
    },
  );
  const result: ReceiptRow[] = [];
  for (const receipt of receipts) {
    if (!Number.isSafeInteger(receipt.receipt_index)) invalid("receipt index");
    const receiptIndex = receipt.receipt_index as number;
    const logs = await database.getAllAsync<ReceiptLogRow>(
      `SELECT log_index, address, data FROM wallet_call_receipt_logs
       WHERE topic = $topic AND account = $account AND chain_id = $chainId
         AND id = $id AND receipt_index = $receiptIndex ORDER BY log_index ASC`,
      {
        $topic: scope.topic,
        $account: scope.account,
        $chainId: scope.chainId,
        $id: id,
        $receiptIndex: receiptIndex,
      },
    );
    if (logs.some((log, index) => log.log_index !== index))
      invalid("receipt log order");
    const decodedLogs: WalletCallReceipt["logs"] = await Promise.all(
      logs.map(async (log, logIndex) => {
        const topics = await database.getAllAsync<ReceiptLogTopicRow>(
          `SELECT topic_index, topic_value FROM wallet_call_receipt_log_topics
           WHERE topic = $topic AND account = $account AND chain_id = $chainId
             AND id = $id AND receipt_index = $receiptIndex AND log_index = $logIndex
           ORDER BY topic_index ASC`,
          {
            $topic: scope.topic,
            $account: scope.account,
            $chainId: scope.chainId,
            $id: id,
            $receiptIndex: receiptIndex,
            $logIndex: logIndex,
          },
        );
        if (topics.some((topic, index) => topic.topic_index !== index))
          invalid("receipt log topic order");
        return {
          address: log.address,
          data: log.data,
          topics: topics.map((topic) => topic.topic_value),
        } as WalletCallReceipt["logs"][number];
      }),
    );
    result.push({ ...receipt, logs: decodedLogs });
  }
  return result;
}

async function readRecord(
  database: SQLiteDatabase,
  scope: WalletCallStatusScope,
  id: string,
): Promise<WalletCallOperationRecord | undefined> {
  const row = await database.getFirstAsync<BundleRow>(
    `SELECT id, topic, account, chain_id, authority_expires_at, call_count,
            status, created_at, updated_at, expires_at
     FROM wallet_call_bundles
     WHERE topic = $topic AND account = $account AND chain_id = $chainId AND id = $id`,
    {
      $topic: scope.topic,
      $account: scope.account,
      $chainId: scope.chainId,
      $id: id,
    },
  );
  if (!row) return undefined;
  const receipts = await readReceipts(database, scope, id);
  return recordFrom(row, receipts);
}

/** Reserves the externally visible id before review, signing, or submission. */
export async function admitWalletCallBundle(
  database: SQLiteDatabase,
  input: AdmitWalletCallBundleInput,
): Promise<AdmitWalletCallBundleResult> {
  if (!validClock(input.nowSeconds) || typeof input.randomBytes !== "function")
    invalid("admission");
  const scope = scopeFrom(input.scope, input.nowSeconds, true);
  const id = input.requestedId ?? randomId(await input.randomBytes(32));
  const candidate = createWalletCallOperationRecord({
    id,
    ...scope,
    callCount: input.callCount,
    status: 100,
    receipts: [],
    createdAt: input.nowSeconds,
    updatedAt: input.nowSeconds,
    expiresAt: input.nowSeconds + 24 * 60 * 60,
  });
  let result: AdmitWalletCallBundleResult = { state: "unavailable" };
  try {
    await database.withExclusiveTransactionAsync(async (transaction) => {
      await transaction.runAsync(
        "DELETE FROM wallet_call_bundles WHERE expires_at <= $nowSeconds",
        { $nowSeconds: input.nowSeconds },
      );
      const existing = await transaction.getFirstAsync<{ readonly id: string }>(
        `SELECT id FROM wallet_call_bundles WHERE topic = $topic AND account = $account AND id = $id`,
        {
          $topic: scope.topic,
          $account: scope.account,
          $id: candidate.id,
        },
      );
      if (existing) {
        result = { state: "duplicate" };
        return;
      }
      const capacity = await transaction.getFirstAsync<{
        readonly count: number;
      }>("SELECT count(*) AS count FROM wallet_call_bundles");
      const scopedCapacity = await transaction.getFirstAsync<{
        readonly count: number;
      }>(
        `SELECT count(*) AS count FROM wallet_call_bundles
         WHERE topic = $topic AND account = $account`,
        { $topic: scope.topic, $account: scope.account },
      );
      if (
        !Number.isSafeInteger(capacity?.count) ||
        !Number.isSafeInteger(scopedCapacity?.count) ||
        (capacity?.count ?? 0) >= MAX_WALLET_CALL_OPERATIONS ||
        (scopedCapacity?.count ?? 0) >=
          MAX_WALLET_CALL_OPERATIONS_PER_APP_SENDER
      ) {
        result = { state: "capacity" };
        return;
      }
      await transaction.runAsync(
        `INSERT INTO wallet_call_bundles (topic, account, chain_id, id, authority_expires_at, call_count, status, created_at, updated_at, expires_at)
         VALUES ($topic, $account, $chainId, $id, $authorityExpiresAt, $callCount, 100, $createdAt, $updatedAt, $expiresAt)`,
        {
          $topic: candidate.topic,
          $account: candidate.account,
          $chainId: candidate.chainId,
          $id: candidate.id,
          $authorityExpiresAt: candidate.authorityExpiresAt,
          $callCount: candidate.callCount,
          $createdAt: candidate.createdAt,
          $updatedAt: candidate.updatedAt,
          $expiresAt: candidate.expiresAt,
        },
      );
      result = {
        state: "admitted",
        status: walletCallOperationStatusResult(candidate),
      };
    });
  } catch {
    return { state: "unavailable" };
  }
  return result;
}

/** Attaches one freshly signed outbox operation exactly at the next call index. */
export async function attachWalletCallOperation(
  database: SQLiteDatabase,
  input: AttachWalletCallOperationInput,
): Promise<AttachWalletCallOperationResult> {
  if (
    !validClock(input.nowSeconds) ||
    !Number.isSafeInteger(input.callIndex) ||
    input.callIndex < 0 ||
    input.callIndex >= 4 ||
    !/^txop:[0-9a-f]{32}$/u.test(input.operationId)
  )
    invalid("attachment");
  const scope = scopeFrom(input.scope, input.nowSeconds);
  let result: AttachWalletCallOperationResult = { state: "unavailable" };
  try {
    await database.withExclusiveTransactionAsync(async (transaction) => {
      const bundle = await readRecord(transaction, scope, input.id);
      if (
        !bundle ||
        bundle.expiresAt <= input.nowSeconds ||
        bundle.status !== 100
      ) {
        result = { state: "unknown" };
        return;
      }
      const attached = await transaction.getAllAsync<{
        readonly call_index: number;
        readonly operation_id: string;
      }>(
        `SELECT call_index, operation_id FROM wallet_call_bundle_operations WHERE topic = $topic AND account = $account AND chain_id = $chainId AND id = $id ORDER BY call_index ASC`,
        {
          $topic: scope.topic,
          $account: scope.account,
          $chainId: scope.chainId,
          $id: bundle.id,
        },
      );
      const sameIndex = attached.find(
        (row) => row.call_index === input.callIndex,
      );
      if (sameIndex) {
        result =
          sameIndex.operation_id === input.operationId
            ? { state: "duplicate" }
            : { state: "conflict" };
        return;
      }
      if (
        attached.length !== input.callIndex ||
        input.callIndex >= bundle.callCount
      ) {
        result = { state: "conflict" };
        return;
      }
      const operation = await transaction.getFirstAsync<{
        readonly chain_id: string;
        readonly signer_address: string;
        readonly profile: string;
        readonly state: string;
        readonly raw_transaction: string | null;
        readonly hash: string | null;
      }>(
        `SELECT chain_id, signer_address, profile, state, raw_transaction, hash
         FROM transaction_operations WHERE operation_id = $operationId`,
        { $operationId: input.operationId },
      );
      if (
        !operation ||
        operation.chain_id !== scope.chainId ||
        operation.signer_address !== scope.account ||
        (operation.profile !== "native-transfer-type2-v1" &&
          operation.profile !== "single-contract-call-type2-v1") ||
        !["signed", "submitting", "submission-uncertain", "submitted"].includes(
          operation.state,
        ) ||
        !/^0x0[24][0-9a-f]+$/u.test(operation.raw_transaction ?? "") ||
        !/^0x[0-9a-f]{64}$/u.test(operation.hash ?? "")
      ) {
        result = { state: "conflict" };
        return;
      }
      const reuse = await transaction.getFirstAsync<{
        readonly operation_id: string;
      }>(
        "SELECT operation_id FROM wallet_call_bundle_operations WHERE operation_id = $operationId",
        { $operationId: input.operationId },
      );
      if (reuse) {
        result = { state: "conflict" };
        return;
      }
      await transaction.runAsync(
        `INSERT INTO wallet_call_bundle_operations (topic, account, chain_id, id, call_index, operation_id) VALUES ($topic, $account, $chainId, $id, $callIndex, $operationId)`,
        {
          $topic: scope.topic,
          $account: scope.account,
          $chainId: scope.chainId,
          $id: bundle.id,
          $callIndex: input.callIndex,
          $operationId: input.operationId,
        },
      );
      await transaction.runAsync(
        `UPDATE wallet_call_bundles
         SET updated_at = CASE WHEN updated_at > $updatedAt THEN updated_at ELSE $updatedAt END
         WHERE topic = $topic AND account = $account AND chain_id = $chainId AND id = $id`,
        {
          $updatedAt: input.nowSeconds,
          $topic: scope.topic,
          $account: scope.account,
          $chainId: scope.chainId,
          $id: bundle.id,
        },
      );
      result = { state: "attached" };
    });
  } catch {
    return { state: "unavailable" };
  }
  return result;
}

/** Lists bounded pending recovery work without calldata or raw transaction bytes. */
export async function listWalletCallReconciliationCandidates(
  database: SQLiteDatabase,
  nowSeconds: number,
): Promise<readonly WalletCallReconciliationCandidate[]> {
  if (!validClock(nowSeconds)) invalid("clock");
  const bundles = await database.getAllAsync<BundleRow>(
    `SELECT id, topic, account, chain_id, authority_expires_at, call_count, status, created_at, updated_at, expires_at
     FROM wallet_call_bundles WHERE status = 100 AND expires_at > $nowSeconds
     ORDER BY topic ASC, account ASC, chain_id ASC, id ASC LIMIT 257`,
    { $nowSeconds: nowSeconds },
  );
  if (bundles.length > MAX_WALLET_CALL_OPERATIONS) invalid("recovery capacity");
  const candidates: WalletCallReconciliationCandidate[] = [];
  for (const row of bundles) {
    const record = recordFrom(row, []);
    const rows = await database.getAllAsync<AttachedOperationRow>(
      `SELECT association.call_index, operation.operation_id, operation.profile, operation.chain_id,
              operation.config_fingerprint, operation.preflight_fingerprint, operation.signer_id,
              operation.signer_address, operation.unsigned_transaction, operation.state,
              operation.raw_transaction, operation.hash, operation.created_at, operation.updated_at, operation.rpc_reference
       FROM wallet_call_bundle_operations AS association
       LEFT JOIN transaction_operations AS operation ON operation.operation_id = association.operation_id
       WHERE association.topic = $topic AND association.account = $account AND association.chain_id = $chainId AND association.id = $id
       ORDER BY association.call_index ASC`,
      {
        $topic: record.topic,
        $account: record.account,
        $chainId: record.chainId,
        $id: record.id,
      },
    );
    if (
      rows.length > record.callCount ||
      rows.some((row, index) => row.call_index !== index)
    )
      invalid("recovery association");
    const operations = rows.map((row) => {
      if (
        !Number.isSafeInteger(row.call_index) ||
        (row.call_index as number) < 0
      )
        invalid("recovery index");
      const operation = revalidateTransactionOperation(row);
      if (
        operation.chainId !== record.chainId ||
        operation.signerAddress !== record.account ||
        (operation.profile !== "native-transfer-type2-v1" &&
          operation.profile !== "single-contract-call-type2-v1") ||
        (operation.state !== "signed" &&
          operation.state !== "submitting" &&
          operation.state !== "submission-uncertain" &&
          operation.state !== "submitted") ||
        operation.hash === null
      )
        invalid("recovery operation");
      return Object.freeze({
        callIndex: row.call_index as number,
        operationId: operation.operationId,
        hash: operation.hash,
        ...(operation.rpcReference
          ? { rpcReference: operation.rpcReference }
          : {}),
        state: operation.state,
      });
    });
    candidates.push(
      Object.freeze({
        scope: Object.freeze({
          topic: record.topic,
          account: record.account,
          chainId: record.chainId,
          authorityExpiresAt: record.authorityExpiresAt,
        }),
        id: record.id,
        callCount: record.callCount,
        operations: Object.freeze(operations),
      }),
    );
  }
  return Object.freeze(candidates);
}

/** Returns unknown for every scope mismatch, including an otherwise known id. */
export async function readWalletCallOperationStatus(
  database: SQLiteDatabase,
  scopeCandidate: WalletCallStatusScope,
  id: string,
  nowSeconds: number,
): Promise<WalletCallOperationStatusResult | undefined> {
  if (!validClock(nowSeconds)) invalid("clock");
  const scope = scopeFrom(scopeCandidate, nowSeconds);
  const record = await readRecord(database, scope, id);
  if (
    !record ||
    record.expiresAt <= nowSeconds ||
    !sameWalletCallStatusScope(record, scope)
  )
    return undefined;
  return walletCallOperationStatusResult(record);
}

export async function settleWalletCallOperation(
  database: SQLiteDatabase,
  input: SettleWalletCallOperationInput,
): Promise<WalletCallOperationStatusResult | undefined> {
  if (!validClock(input.nowSeconds)) invalid("clock");
  const scope = scopeFrom(input.scope, input.nowSeconds);
  if (
    input.status !== 400 &&
    input.status !== 200 &&
    input.status !== 500 &&
    input.status !== 600
  )
    invalid("status");
  const receipts = input.receipts ?? [];
  let result: WalletCallOperationStatusResult | undefined;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const current = await readRecord(transaction, scope, input.id);
    if (!current || current.expiresAt <= input.nowSeconds) return;
    const associationCount = await transaction.getFirstAsync<{
      readonly count: number;
    }>(
      `SELECT count(*) AS count FROM wallet_call_bundle_operations
       WHERE topic = $topic AND account = $account AND chain_id = $chainId AND id = $id`,
      {
        $topic: scope.topic,
        $account: scope.account,
        $chainId: scope.chainId,
        $id: current.id,
      },
    );
    const attached = associationCount?.count;
    if (
      typeof attached !== "number" ||
      !Number.isSafeInteger(attached) ||
      attached < 0 ||
      attached > current.callCount
    )
      invalid("association");
    const attachedCount = attached as number;
    const attachedOperations =
      input.status === 400
        ? undefined
        : await transaction.getAllAsync<{
            readonly call_index: unknown;
            readonly hash: unknown;
          }>(
            `SELECT association.call_index, operation.hash
             FROM wallet_call_bundle_operations AS association
             INNER JOIN transaction_operations AS operation
               ON operation.operation_id = association.operation_id
             WHERE association.topic = $topic
               AND association.account = $account
               AND association.chain_id = $chainId
               AND association.id = $id
             ORDER BY association.call_index ASC`,
            {
              $topic: scope.topic,
              $account: scope.account,
              $chainId: scope.chainId,
              $id: current.id,
            },
          );
    const signedAssociationCount =
      input.status === 400
        ? await transaction.getFirstAsync<{ readonly count: number }>(
            `SELECT count(*) AS count
             FROM wallet_call_bundle_operations AS association
             INNER JOIN transaction_operations AS operation
               ON operation.operation_id = association.operation_id
             WHERE association.topic = $topic
               AND association.account = $account
               AND association.chain_id = $chainId
               AND association.id = $id
               AND operation.state = 'signed'`,
            {
              $topic: scope.topic,
              $account: scope.account,
              $chainId: scope.chainId,
              $id: current.id,
            },
          )
        : undefined;
    if (
      (input.status === 400 &&
        (!Number.isSafeInteger(signedAssociationCount?.count) ||
          signedAssociationCount?.count !== attachedCount)) ||
      (input.status !== 400 &&
        (attachedCount === 0 ||
          receipts.length > attachedCount ||
          attachedOperations === undefined ||
          attachedOperations.length !== attachedCount ||
          attachedOperations.some(
            (operation, index) =>
              operation.call_index !== index ||
              typeof operation.hash !== "string" ||
              !/^0x[0-9a-f]{64}$/u.test(operation.hash) ||
              (index < receipts.length &&
                receipts[index]?.transactionHash !== operation.hash),
          ) ||
          (input.status === 200 && attachedCount !== current.callCount)))
    )
      invalid("settlement association");
    const next = createWalletCallOperationRecord({
      ...current,
      status: input.status as WalletCallDurableStatusCode,
      receipts,
      updatedAt: Math.max(current.updatedAt, input.nowSeconds),
    });
    if (current.status !== 100) {
      const currentResult = walletCallOperationStatusResult(current);
      const nextResult = walletCallOperationStatusResult(next);
      if (JSON.stringify(currentResult) !== JSON.stringify(nextResult))
        invalid("terminal transition");
      result = currentResult;
      return;
    }
    await transaction.runAsync(
      `UPDATE wallet_call_bundles SET status = $status, updated_at = $updatedAt
       WHERE topic = $topic AND account = $account AND chain_id = $chainId AND id = $id`,
      {
        $status: next.status,
        $updatedAt: next.updatedAt,
        $topic: scope.topic,
        $account: scope.account,
        $chainId: scope.chainId,
        $id: next.id,
      },
    );
    for (const [receiptIndex, receipt] of next.receipts.entries()) {
      await transaction.runAsync(
        `INSERT INTO wallet_call_receipts (
           topic, account, chain_id, id, receipt_index, status, block_hash,
           block_number, gas_used, transaction_hash
         ) VALUES (
           $topic, $account, $chainId, $id, $receiptIndex, $status, $blockHash,
           $blockNumber, $gasUsed, $transactionHash
         )`,
        {
          $topic: scope.topic,
          $account: scope.account,
          $chainId: scope.chainId,
          $id: next.id,
          $receiptIndex: receiptIndex,
          $status: receipt.status,
          $blockHash: receipt.blockHash,
          $blockNumber: receipt.blockNumber,
          $gasUsed: receipt.gasUsed,
          $transactionHash: receipt.transactionHash,
        },
      );
      for (const [logIndex, log] of receipt.logs.entries()) {
        await transaction.runAsync(
          `INSERT INTO wallet_call_receipt_logs (
             topic, account, chain_id, id, receipt_index, log_index, address, data
           ) VALUES (
             $topic, $account, $chainId, $id, $receiptIndex, $logIndex, $address, $data
           )`,
          {
            $topic: scope.topic,
            $account: scope.account,
            $chainId: scope.chainId,
            $id: next.id,
            $receiptIndex: receiptIndex,
            $logIndex: logIndex,
            $address: log.address,
            $data: log.data,
          },
        );
        for (const [topicIndex, topic] of log.topics.entries()) {
          await transaction.runAsync(
            `INSERT INTO wallet_call_receipt_log_topics (
               topic, account, chain_id, id, receipt_index, log_index,
               topic_index, topic_value
             ) VALUES (
               $topic, $account, $chainId, $id, $receiptIndex, $logIndex,
               $topicIndex, $topicValue
             )`,
            {
              $topic: scope.topic,
              $account: scope.account,
              $chainId: scope.chainId,
              $id: next.id,
              $receiptIndex: receiptIndex,
              $logIndex: logIndex,
              $topicIndex: topicIndex,
              $topicValue: topic,
            },
          );
        }
      }
    }
    result = walletCallOperationStatusResult(next);
  });
  return result;
}

/** Receipt-driven terminal reconciliation; off-chain 400 uses settle directly. */
export async function reconcileWalletCallOperation(
  database: SQLiteDatabase,
  input: Omit<SettleWalletCallOperationInput, "status"> & {
    readonly status: WalletCallOnchainStatusCode;
    readonly receipts: readonly WalletCallReceipt[];
  },
): Promise<WalletCallOperationStatusResult | undefined> {
  return settleWalletCallOperation(database, input);
}
