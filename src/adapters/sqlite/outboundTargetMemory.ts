import type { SQLiteDatabase } from "expo-sqlite";

import { hashOutboundTarget } from "../../domain/outboundTargetMemory";
import type { TransactionOperationProfile } from "./transactionOperations";

const HASH = /^0x[0-9a-f]{64}$/;
export const MAX_OUTBOUND_TARGET_MEMORY_ROWS = 1_000;
const PROFILES = new Set<TransactionOperationProfile>([
  "native-transfer-type2-v1",
  "single-contract-call-type2-v1",
  "erc20-transfer-type2-v1",
]);

function input(
  accountId: unknown,
  chainId: unknown,
  profile: unknown,
  targetAddress: unknown,
) {
  if (
    typeof accountId !== "string" ||
    !/^local:[0-9a-f]{32}:0x[0-9a-f]{40}$/.test(accountId) ||
    typeof chainId !== "string" ||
    !/^eip155:(?:[1-9][0-9]*)$/.test(chainId) ||
    typeof profile !== "string" ||
    !PROFILES.has(profile as TransactionOperationProfile)
  )
    throw new Error("Invalid outbound target memory input");
  return Object.freeze({
    accountId,
    chainId,
    profile: profile as TransactionOperationProfile,
    targetHash: hashOutboundTarget(targetAddress),
  });
}

function queryParameters(
  value: ReturnType<typeof input>,
): Record<string, string> {
  return {
    $accountId: value.accountId,
    $chainId: value.chainId,
    $profile: value.profile,
    $targetHash: value.targetHash,
  };
}

async function rowCount(database: SQLiteDatabase): Promise<number> {
  const row = await database.getFirstAsync<{ readonly count: unknown }>(
    "SELECT count(*) AS count FROM outbound_target_memory",
  );
  if (
    !Number.isSafeInteger(row?.count) ||
    (row?.count as number) < 0 ||
    (row?.count as number) > MAX_OUTBOUND_TARGET_MEMORY_ROWS
  ) {
    throw new Error("Invalid outbound target memory capacity");
  }
  return row?.count as number;
}

export async function readOutboundTargetMemory(
  transaction: SQLiteDatabase,
  accountId: string,
  cutoff: number,
  now: number,
) {
  await rowCount(transaction);
  const rows = await transaction.getAllAsync<{
    readonly chain_id: string;
    readonly profile: TransactionOperationProfile;
    readonly target_hash: string;
  }>(
    `SELECT chain_id, profile, target_hash FROM outbound_target_memory
     WHERE account_id = $accountId AND last_submitted_at BETWEEN $cutoff AND $now
     LIMIT ${MAX_OUTBOUND_TARGET_MEMORY_ROWS + 1}`,
    { $accountId: accountId, $cutoff: cutoff, $now: now },
  );
  if (
    rows.length > MAX_OUTBOUND_TARGET_MEMORY_ROWS ||
    rows.some(
      (row) =>
        !/^eip155:[1-9][0-9]*$/.test(row.chain_id) ||
        !PROFILES.has(row.profile) ||
        !HASH.test(row.target_hash),
    )
  ) {
    throw new Error("Invalid outbound target history");
  }
  return rows;
}

type SubmittedOutboundTarget = {
  readonly accountId: string;
  readonly chainId: string;
  readonly profile: TransactionOperationProfile;
  readonly targetAddress: string;
  readonly submittedAtMs: number;
};

export async function rememberSubmittedOutboundTarget(
  database: SQLiteDatabase,
  value: SubmittedOutboundTarget,
): Promise<void> {
  await database.withExclusiveTransactionAsync((transaction) =>
    rememberSubmittedOutboundTargetInTransaction(transaction, value),
  );
}

/** Records a hash inside the acknowledged submission's exclusive transaction. */
export async function rememberSubmittedOutboundTargetInTransaction(
  transaction: SQLiteDatabase,
  value: SubmittedOutboundTarget,
): Promise<void> {
  const canonical = input(
    value.accountId,
    value.chainId,
    value.profile,
    value.targetAddress,
  );
  if (!Number.isSafeInteger(value.submittedAtMs) || value.submittedAtMs <= 0) {
    throw new Error("Invalid outbound target memory time");
  }
  const existing = await rowCount(transaction);
  const prior = await transaction.getFirstAsync<{
    readonly target_hash: string;
  }>(
    `SELECT target_hash FROM outbound_target_memory WHERE account_id = $accountId
       AND chain_id = $chainId AND profile = $profile AND target_hash = $targetHash`,
    queryParameters(canonical),
  );
  if (!prior && existing === MAX_OUTBOUND_TARGET_MEMORY_ROWS) {
    await transaction.runAsync(
      `DELETE FROM outbound_target_memory WHERE rowid IN (
           SELECT rowid FROM outbound_target_memory
           ORDER BY last_submitted_at ASC, first_submitted_at ASC, target_hash ASC
           LIMIT 1
         )`,
    );
  }
  const result = await transaction.runAsync(
    `INSERT INTO outbound_target_memory (
         account_id, chain_id, profile, target_hash, first_submitted_at, last_submitted_at
       ) VALUES ($accountId, $chainId, $profile, $targetHash, $submittedAt, $submittedAt)
       ON CONFLICT(account_id, chain_id, profile, target_hash) DO UPDATE SET
         last_submitted_at = excluded.last_submitted_at
       WHERE outbound_target_memory.last_submitted_at <= excluded.last_submitted_at`,
    {
      $accountId: canonical.accountId,
      $chainId: canonical.chainId,
      $profile: canonical.profile,
      $targetHash: canonical.targetHash,
      $submittedAt: value.submittedAtMs,
    },
  );
  if (result.changes !== 1)
    throw new Error("Outbound target memory changed concurrently");
}

/** This is risk-only history: false means unknown/new, never a trust grant. */
export async function hasSubmittedOutboundTarget(
  database: SQLiteDatabase,
  value: {
    readonly accountId: string;
    readonly chainId: string;
    readonly profile: TransactionOperationProfile;
    readonly targetAddress: string;
  },
): Promise<boolean> {
  const canonical = input(
    value.accountId,
    value.chainId,
    value.profile,
    value.targetAddress,
  );
  let known: boolean | undefined;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    await rowCount(transaction);
    const row = await transaction.getFirstAsync<{
      readonly target_hash: unknown;
    }>(
      `SELECT target_hash FROM outbound_target_memory
       WHERE account_id = $accountId AND chain_id = $chainId
         AND profile = $profile AND target_hash = $targetHash`,
      queryParameters(canonical),
    );
    if (!row) {
      known = false;
      return;
    }
    if (
      row.target_hash !== canonical.targetHash ||
      !HASH.test(row.target_hash as string)
    ) {
      throw new Error("Invalid outbound target memory row");
    }
    known = true;
  });
  if (known === undefined)
    throw new Error("Outbound target memory unavailable");
  return known;
}
