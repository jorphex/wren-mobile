import type { SQLiteDatabase } from "expo-sqlite";

import type { Account } from "../../domain/account";
import { readAccountRegistryInTransaction } from "./accountRegistry";

interface PendingAccountActivationRow {
  readonly account_id: string;
}

/** Reads the one public-only activation intent through a caller-owned transaction. */
export async function readPendingAccountActivationInTransaction(
  database: SQLiteDatabase,
): Promise<Account["id"] | null> {
  const rows = await database.getAllAsync<PendingAccountActivationRow>(
    "SELECT account_id FROM pending_account_activation LIMIT 2",
  );
  if (rows.length === 0) return null;
  if (rows.length !== 1) {
    throw new Error("Pending account activation is corrupt");
  }
  const registry = await readAccountRegistryInTransaction(database);
  const account = registry.accounts.find(
    ({ id }) => id === rows[0]?.account_id,
  );
  if (!account) {
    throw new Error("Pending account activation is not live");
  }
  return account.id;
}

/** Reads the durable activation intent in one internally consistent snapshot. */
export async function readPendingAccountActivation(
  database: SQLiteDatabase,
): Promise<Account["id"] | null> {
  let accountId: Account["id"] | null | undefined;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    accountId = await readPendingAccountActivationInTransaction(transaction);
  });
  if (accountId === undefined) {
    throw new Error("Pending account activation could not be read");
  }
  return accountId;
}

/** Couples an admitted public account to its still-required authority settlement. */
export async function persistPendingAccountActivationInTransaction(
  database: SQLiteDatabase,
  accountId: Account["id"],
): Promise<void> {
  const registry = await readAccountRegistryInTransaction(database);
  if (!registry.accounts.some(({ id }) => id === accountId)) {
    throw new Error("Pending account activation must be live and admitted");
  }
  const existing = await database.getFirstAsync<PendingAccountActivationRow>(
    "SELECT account_id FROM pending_account_activation WHERE singleton = 1",
  );
  if (existing) {
    if (existing.account_id !== accountId) {
      throw new Error("Another account activation must finish first");
    }
    return;
  }
  const inserted = await database.runAsync(
    `INSERT INTO pending_account_activation (singleton, account_id)
     VALUES (1, $accountId)`,
    { $accountId: accountId },
  );
  if (inserted.changes !== 1) {
    throw new Error("Pending account activation was not persisted");
  }
}

/** Cancels an exact intent inside the same transaction that removes its account authority. */
export async function cancelPendingAccountActivationInTransaction(
  database: SQLiteDatabase,
  accountIds: readonly Account["id"][],
): Promise<void> {
  if (accountIds.length === 0) return;
  const pending = await readPendingAccountActivationInTransaction(database);
  if (pending === null || !accountIds.includes(pending)) return;
  const deleted = await database.runAsync(
    `DELETE FROM pending_account_activation
     WHERE singleton = 1 AND account_id = $accountId`,
    { $accountId: pending },
  );
  if (deleted.changes !== 1) {
    throw new Error("Pending account activation cancellation failed");
  }
}

/** Clears only the exact account after the caller completed every authority boundary. */
export async function clearPendingAccountActivation(
  database: SQLiteDatabase,
  accountId: Account["id"],
): Promise<void> {
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const pending =
      await readPendingAccountActivationInTransaction(transaction);
    if (pending === null) return;
    if (pending !== accountId) {
      throw new Error("Another account activation is still pending");
    }
    const registry = await readAccountRegistryInTransaction(transaction);
    if (registry.selected?.id !== accountId) {
      throw new Error("Pending account is not selected");
    }
    const deleted = await transaction.runAsync(
      `DELETE FROM pending_account_activation
       WHERE singleton = 1 AND account_id = $accountId`,
      { $accountId: accountId },
    );
    if (deleted.changes !== 1) {
      throw new Error("Pending account activation was not cleared");
    }
  });
}
