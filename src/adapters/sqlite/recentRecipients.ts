import type { SQLiteDatabase } from "expo-sqlite";

import {
  canonicalRecentRecipient,
  MAX_RECENT_RECIPIENTS,
  pruneRecentRecipients,
  RECENT_RECIPIENT_RETENTION_MS,
  type RecentRecipient,
} from "../../domain/recentRecipients";

interface RecentRecipientRow {
  readonly account_id: unknown;
  readonly chain_id: unknown;
  readonly address: unknown;
  readonly confirmed_at: unknown;
}

const listeners = new Set<() => void>();

/** Post-commit signal only; readers always re-read scoped SQLite state. */
export function subscribeToRecentRecipients(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Call only after an outer transaction that changed recipient memory commits. */
export function notifyRecentRecipientsChanged() {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // Convenience state cannot let one presentation listener block another.
    }
  }
}

export interface RecentRecipientSetting {
  readonly enabled: boolean;
  /** No pre-opt-in receipt can enter convenience history. */
  readonly enabledAt: number | null;
}

function decodeSetting(
  rows: readonly {
    readonly singleton: unknown;
    readonly enabled: unknown;
    readonly enabled_at: unknown;
  }[],
): RecentRecipientSetting {
  const row = rows[0];
  if (
    rows.length !== 1 ||
    row?.singleton !== 1 ||
    (row.enabled !== 0 && row.enabled !== 1) ||
    (row.enabled === 1 &&
      (!Number.isSafeInteger(row.enabled_at) ||
        (row.enabled_at as number) <= 0)) ||
    (row.enabled === 0 && row.enabled_at !== null)
  ) {
    throw new Error("Recent recipient setting is missing or corrupt");
  }
  return Object.freeze({
    enabled: row.enabled === 1,
    enabledAt: row.enabled === 1 ? (row.enabled_at as number) : null,
  });
}

export async function readRecentRecipientSetting(
  database: SQLiteDatabase,
): Promise<RecentRecipientSetting> {
  return decodeSetting(
    await database.getAllAsync<{
      readonly singleton: unknown;
      readonly enabled: unknown;
      readonly enabled_at: unknown;
    }>("SELECT singleton, enabled, enabled_at FROM recent_recipient_settings"),
  );
}

function row(value: RecentRecipientRow): RecentRecipient {
  return canonicalRecentRecipient({
    accountId: value.account_id,
    chainId: value.chain_id,
    address: value.address,
    confirmedAt: value.confirmed_at,
  });
}

function scope(
  accountId: string,
  chainId: string,
): {
  readonly accountId: `local:${string}:${string}`;
  readonly chainId: `eip155:${string}`;
} {
  const candidate = canonicalRecentRecipient({
    accountId,
    chainId,
    address: "0x0000000000000000000000000000000000000001",
    confirmedAt: 1,
  });
  return Object.freeze({
    accountId: candidate.accountId,
    chainId: candidate.chainId,
  });
}

export async function recentRecipientsEnabled(
  database: SQLiteDatabase,
): Promise<boolean> {
  return (await readRecentRecipientSetting(database)).enabled;
}

export async function setRecentRecipientsEnabled(
  database: SQLiteDatabase,
  enabled: boolean,
  now = Date.now(),
): Promise<void> {
  if (typeof enabled !== "boolean")
    throw new Error("Invalid recent recipient preference");
  if (!Number.isSafeInteger(now) || now <= 0) {
    throw new Error("Invalid recent recipient preference time");
  }
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const current = await readRecentRecipientSetting(transaction);
    const result = await transaction.runAsync(
      `UPDATE recent_recipient_settings SET enabled = $enabled, enabled_at = $enabledAt
       WHERE singleton = 1`,
      {
        $enabled: enabled ? 1 : 0,
        $enabledAt: enabled ? (current.enabledAt ?? now) : null,
      },
    );
    if (result.changes !== 1)
      throw new Error("Recent recipient setting is missing or corrupt");
    if (!enabled) {
      await transaction.runAsync("DELETE FROM recent_recipients");
    }
  });
  notifyRecentRecipientsChanged();
}

export async function listRecentRecipients(
  database: SQLiteDatabase,
  accountId: string,
  chainId: string,
  now = Date.now(),
): Promise<readonly RecentRecipient[]> {
  const canonicalScope = scope(accountId, chainId);
  let recipients: readonly RecentRecipient[] | undefined;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    if (!(await recentRecipientsEnabled(transaction))) {
      recipients = Object.freeze([]);
      return;
    }
    // The retention cap is global, not per scope. Prune globally before
    // projecting this account/network's subset so stale plaintext never grows
    // just because the user stops visiting one account.
    await transaction.runAsync(
      "DELETE FROM recent_recipients WHERE confirmed_at < $cutoff",
      { $cutoff: Math.max(0, now - RECENT_RECIPIENT_RETENTION_MS) },
    );
    const future = await transaction.getFirstAsync<{
      readonly count: unknown;
    }>(
      "SELECT count(*) AS count FROM recent_recipients WHERE confirmed_at > $now",
      { $now: now },
    );
    if (future?.count !== 0) {
      throw new Error("Recent recipient time is corrupt");
    }
    const rows = await transaction.getAllAsync<RecentRecipientRow>(
      `SELECT account_id, chain_id, address, confirmed_at FROM recent_recipients
       WHERE account_id = $accountId AND chain_id = $chainId
       ORDER BY confirmed_at DESC, address ASC LIMIT 51`,
      {
        $accountId: canonicalScope.accountId,
        $chainId: canonicalScope.chainId,
      },
    );
    const values = rows.map(row);
    if (values.length > MAX_RECENT_RECIPIENTS)
      throw new Error("Recent recipient capacity is corrupt");
    recipients = pruneRecentRecipients(values, now);
  });
  if (!recipients) throw new Error("Recent recipients are unavailable");
  return recipients;
}

/** Called only by the Activity receipt observer after a local successful send. */
export async function recordConfirmedRecentRecipient(
  database: SQLiteDatabase,
  candidate: unknown,
  now: number,
  submittedAt: unknown,
): Promise<void> {
  const value = canonicalRecentRecipient(candidate);
  if (
    !Number.isSafeInteger(now) ||
    now <= 0 ||
    value.confirmedAt > now ||
    !Number.isSafeInteger(submittedAt) ||
    (submittedAt as number) <= 0 ||
    (submittedAt as number) > value.confirmedAt
  ) {
    throw new Error("Invalid recent recipient confirmation time");
  }
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const setting = await readRecentRecipientSetting(transaction);
    if (
      !setting.enabled ||
      setting.enabledAt === null ||
      (submittedAt as number) < setting.enabledAt
    ) {
      return;
    }
    const cutoff = Math.max(0, now - RECENT_RECIPIENT_RETENTION_MS);
    await transaction.runAsync(
      "DELETE FROM recent_recipients WHERE confirmed_at < $cutoff",
      { $cutoff: cutoff },
    );
    const existing = await transaction.getFirstAsync<{
      readonly address: unknown;
    }>(
      `SELECT address FROM recent_recipients WHERE account_id = $accountId AND chain_id = $chainId
       AND address = $address COLLATE NOCASE`,
      {
        $accountId: value.accountId,
        $chainId: value.chainId,
        $address: value.address,
      },
    );
    if (!existing) {
      const count = await transaction.getFirstAsync<{
        readonly count: unknown;
      }>("SELECT count(*) AS count FROM recent_recipients");
      const countValue = count?.count;
      if (
        !Number.isSafeInteger(countValue) ||
        (countValue as number) < 0 ||
        (countValue as number) > MAX_RECENT_RECIPIENTS
      ) {
        throw new Error("Recent recipient capacity is corrupt");
      }
      if ((countValue as number) === MAX_RECENT_RECIPIENTS) {
        await transaction.runAsync(
          `DELETE FROM recent_recipients WHERE rowid IN (
             SELECT rowid FROM recent_recipients
             ORDER BY confirmed_at ASC, account_id ASC, chain_id ASC, address ASC LIMIT 1
           )`,
        );
      }
    }
    const write = await transaction.runAsync(
      `INSERT INTO recent_recipients (account_id, chain_id, address, confirmed_at)
       VALUES ($accountId, $chainId, $address, $confirmedAt)
       ON CONFLICT(account_id, chain_id, address) DO UPDATE SET confirmed_at = excluded.confirmed_at
       WHERE recent_recipients.confirmed_at <= excluded.confirmed_at`,
      {
        $accountId: value.accountId,
        $chainId: value.chainId,
        $address: value.address,
        $confirmedAt: value.confirmedAt,
      },
    );
    if (write.changes !== 1)
      throw new Error("Recent recipient changed concurrently");
  });
  notifyRecentRecipientsChanged();
}

export async function clearRecentRecipients(
  database: SQLiteDatabase,
): Promise<void> {
  await database.withExclusiveTransactionAsync(async (transaction) => {
    await clearRecentRecipientsInTransaction(transaction);
  });
  notifyRecentRecipientsChanged();
}

/** For the Activity clear-all transaction; never opens a nested transaction. */
export async function clearRecentRecipientsInTransaction(
  database: SQLiteDatabase,
): Promise<void> {
  await database.runAsync("DELETE FROM recent_recipients");
  const row = await database.getFirstAsync<{ readonly count: unknown }>(
    "SELECT count(*) AS count FROM recent_recipients",
  );
  if (row?.count !== 0)
    throw new Error("Recent recipients could not be cleared");
}
