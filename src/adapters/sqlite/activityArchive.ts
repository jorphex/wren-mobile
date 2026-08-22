import type { SQLiteDatabase } from "expo-sqlite";

import {
  clearRecentRecipientsInTransaction,
  notifyRecentRecipientsChanged,
} from "./recentRecipients";

export const MAX_ACTIVITY_ARCHIVES = 1_000;

const OPERATION_ID = /^txop:[0-9a-f]{32}$/u;

function operationId(candidate: unknown): `txop:${string}` {
  if (typeof candidate !== "string" || !OPERATION_ID.test(candidate)) {
    throw new Error("Invalid Activity archive operation id");
  }
  return candidate as `txop:${string}`;
}

function timestamp(candidate: unknown): number {
  if (!Number.isSafeInteger(candidate) || (candidate as number) <= 0) {
    throw new Error("Invalid Activity archive time");
  }
  return candidate as number;
}

function updatedAt(candidate: unknown): number {
  if (!Number.isSafeInteger(candidate) || (candidate as number) <= 0) {
    throw new Error("Invalid Activity operation version");
  }
  return candidate as number;
}

export async function listArchivedActivityOperationIds(
  database: SQLiteDatabase,
): Promise<ReadonlySet<`txop:${string}`>> {
  const rows = await database.getAllAsync<{
    readonly operation_id: unknown;
    readonly archived_at: unknown;
  }>(
    `SELECT operation_id, archived_at FROM activity_archives
     ORDER BY archived_at DESC, operation_id ASC
     LIMIT ${MAX_ACTIVITY_ARCHIVES + 1}`,
  );
  if (rows.length > MAX_ACTIVITY_ARCHIVES) {
    throw new Error("Activity archive capacity is corrupt");
  }
  const ids = new Set<`txop:${string}`>();
  for (const row of rows) {
    const id = operationId(row.operation_id);
    timestamp(row.archived_at);
    if (ids.has(id)) throw new Error("Activity archive is corrupt");
    ids.add(id);
  }
  return ids;
}

/** Hides only a settled/interrupted local operation; signed recovery stays visible. */
export async function archiveActivityOperation(
  database: SQLiteDatabase,
  input: Readonly<{
    operationId: unknown;
    expectedUpdatedAt: unknown;
    archivedAtMs: unknown;
  }>,
): Promise<boolean> {
  const id = operationId(input.operationId);
  const expected = updatedAt(input.expectedUpdatedAt);
  const archivedAt = timestamp(input.archivedAtMs);
  let changed = false;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const existing = await transaction.getFirstAsync<{
      readonly operation_id: unknown;
    }>(
      "SELECT operation_id FROM activity_archives WHERE operation_id = $operationId",
      { $operationId: id },
    );
    if (existing != null) {
      if (operationId(existing.operation_id) !== id) {
        throw new Error("Activity archive is corrupt");
      }
      return;
    }
    const count = await transaction.getFirstAsync<{ readonly count: unknown }>(
      "SELECT count(*) AS count FROM activity_archives",
    );
    if (
      !Number.isSafeInteger(count?.count) ||
      (count?.count as number) < 0 ||
      (count?.count as number) >= MAX_ACTIVITY_ARCHIVES
    ) {
      throw new Error("Activity archive capacity is unavailable");
    }
    const result = await transaction.runAsync(
      `INSERT INTO activity_archives (operation_id, archived_at)
       SELECT operation_id, $archivedAt FROM transaction_operations
       WHERE operation_id = $operationId AND updated_at = $expectedUpdatedAt
         AND state IN ('interrupted', 'submitted')
       ON CONFLICT(operation_id) DO NOTHING`,
      {
        $operationId: id,
        $expectedUpdatedAt: expected,
        $archivedAt: archivedAt,
      },
    );
    changed = result.changes === 1;
  });
  return changed;
}

export async function restoreArchivedActivityOperation(
  database: SQLiteDatabase,
  candidate: unknown,
): Promise<boolean> {
  const id = operationId(candidate);
  const result = await database.runAsync(
    "DELETE FROM activity_archives WHERE operation_id = $operationId",
    { $operationId: id },
  );
  return result.changes === 1;
}

export interface ClearableActivityOperation {
  readonly operationId: unknown;
  readonly expectedUpdatedAt: unknown;
}

export interface ClearCompletedActivityHistoryResult {
  readonly cleared: number;
  /** Rows owned by a durable multi-operation/replacement workflow remain available. */
  readonly skipped: number;
}

/**
 * Explicit clear deletes only records already classified by the current local
 * timeline as completed. Active signed/submission recovery is never supplied
 * by the UI. Submitted-target and recent-recipient memory are cleared in the
 * same transaction after the user confirms the global clear.
 */
export async function clearCompletedActivityHistory(
  database: SQLiteDatabase,
  candidates: readonly ClearableActivityOperation[],
): Promise<ClearCompletedActivityHistoryResult> {
  if (candidates.length > MAX_ACTIVITY_ARCHIVES) {
    throw new Error("Too many Activity records to clear");
  }
  const exact = candidates.map((candidate) =>
    Object.freeze({
      operationId: operationId(candidate.operationId),
      expectedUpdatedAt: updatedAt(candidate.expectedUpdatedAt),
    }),
  );
  if (
    new Set(exact.map((candidate) => candidate.operationId)).size !==
    exact.length
  ) {
    throw new Error("Duplicate Activity clear operation");
  }
  let cleared = 0;
  let skipped = 0;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    for (const candidate of exact) {
      const current = await transaction.getFirstAsync<{
        readonly state: unknown;
        readonly updated_at: unknown;
      }>(
        `SELECT state, updated_at FROM transaction_operations
         WHERE operation_id = $operationId`,
        { $operationId: candidate.operationId },
      );
      if (
        current?.updated_at !== candidate.expectedUpdatedAt ||
        (current?.state !== "interrupted" && current?.state !== "submitted")
      ) {
        skipped += 1;
        continue;
      }
      const protectedReference = await transaction.getFirstAsync<{
        readonly count: unknown;
      }>(
        `SELECT (
          (SELECT count(*) FROM wallet_call_bundle_operations
            WHERE operation_id = $operationId) +
          (SELECT count(*) FROM earn_workflow_steps
            WHERE operation_id = $operationId) +
          (SELECT count(*) FROM sweep_operation_calls
            WHERE transaction_operation_id = $operationId) +
          (SELECT count(*) FROM transaction_replacement_lineages
            WHERE original_operation_id = $operationId)
        ) AS count`,
        { $operationId: candidate.operationId },
      );
      if (
        !Number.isSafeInteger(protectedReference?.count) ||
        (protectedReference?.count as number) < 0
      ) {
        throw new Error("Activity ownership check is unavailable");
      }
      if ((protectedReference?.count as number) > 0) {
        skipped += 1;
        continue;
      }
      const result = await transaction.runAsync(
        `DELETE FROM transaction_operations
         WHERE operation_id = $operationId AND updated_at = $expectedUpdatedAt
           AND state IN ('interrupted', 'submitted')`,
        {
          $operationId: candidate.operationId,
          $expectedUpdatedAt: candidate.expectedUpdatedAt,
        },
      );
      if (result.changes === 1) {
        cleared += 1;
      } else {
        // The exact precondition was no longer true. A privacy clear remains
        // best-effort for that row, never partially rolls back safe peers.
        skipped += 1;
      }
    }
    await transaction.runAsync("DELETE FROM outbound_target_memory");
    // These are local presentation records, not signed-recovery or network
    // authority. Keep incoming cursors so an explicit privacy clear does not
    // immediately repopulate the same historical log range.
    // Both supplemental projections are settled, local presentation rows.
    // Count them with transaction rows so confirmation/result copy never
    // suggests that only transaction-operation records were removed. Keep
    // incoming cursors: a privacy clear must not immediately rediscover the
    // exact range it just removed.
    const walletConnect = await transaction.runAsync(
      "DELETE FROM wallet_connect_request_events",
    );
    const incoming = await transaction.runAsync(
      "DELETE FROM incoming_erc20_activity",
    );
    if (
      !Number.isSafeInteger(walletConnect.changes) ||
      walletConnect.changes < 0 ||
      !Number.isSafeInteger(incoming.changes) ||
      incoming.changes < 0
    ) {
      throw new Error("Activity presentation clear count is unavailable");
    }
    cleared += walletConnect.changes + incoming.changes;
    await clearRecentRecipientsInTransaction(transaction);
  });
  notifyRecentRecipientsChanged();
  return Object.freeze({ cleared, skipped });
}
