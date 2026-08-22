import type { SQLiteDatabase } from "expo-sqlite";

import {
  createWatchOnlyAccount,
  type WatchOnlyAccount,
} from "../../domain/account";
import {
  readAccountRegistryInTransaction,
  reselectBeforeRemovalInTransaction,
  selectFirstAccountIfUnsetInTransaction,
} from "./accountRegistry";
import { saveAccountLabelInTransaction } from "./accountProfiles";
import {
  cancelPendingAccountActivationInTransaction,
  persistPendingAccountActivationInTransaction,
} from "./pendingAccountActivation";

interface AccountRow {
  readonly id: string;
  readonly type: string;
  readonly address: string;
}

export function decodeWatchOnlyAccountRow(row: AccountRow): WatchOnlyAccount {
  if (row.type !== "watch")
    throw new Error("Unsupported persisted account type");

  const account = createWatchOnlyAccount(row.address);
  if (row.id !== account.id)
    throw new Error("Persisted account identity mismatch");
  return account;
}

export async function saveWatchOnlyAccount(
  database: SQLiteDatabase,
  account: WatchOnlyAccount,
  label?: string,
) {
  await database.withExclusiveTransactionAsync(async (transaction) => {
    await transaction.runAsync(
      `INSERT INTO accounts (id, type, address, created_at)
       VALUES ($id, $type, $address, $createdAt)
       ON CONFLICT(id) DO NOTHING`,
      {
        $id: account.id,
        $type: account.type,
        $address: account.address,
        $createdAt: Date.now(),
      },
    );
    const persisted = await transaction.getFirstAsync<AccountRow>(
      "SELECT id, type, address FROM accounts WHERE id = $id",
      { $id: account.id },
    );
    if (
      !persisted ||
      !sameWatchOnlyAccount(decodeWatchOnlyAccountRow(persisted), account)
    ) {
      throw new Error("Watch-only account admission conflict");
    }
    await selectFirstAccountIfUnsetInTransaction(transaction, account.id);
    if (label !== undefined) {
      await saveAccountLabelInTransaction(transaction, account.id, label);
    }
    await persistPendingAccountActivationInTransaction(transaction, account.id);
  });
}

export async function listWatchOnlyAccounts(
  database: SQLiteDatabase,
): Promise<readonly WatchOnlyAccount[]> {
  const rows = await database.getAllAsync<AccountRow>(
    `SELECT id, type, address FROM accounts
     WHERE type = 'watch'
     ORDER BY created_at ASC, id ASC`,
  );

  return Object.freeze(rows.map((row) => decodeWatchOnlyAccountRow(row)));
}

export type RemoveWatchOnlyAccountResult = Readonly<{
  outcome: "removed" | "already-removed";
}>;

export async function removeWatchOnlyAccount(
  database: SQLiteDatabase,
  candidate: WatchOnlyAccount,
): Promise<RemoveWatchOnlyAccountResult> {
  const account = createWatchOnlyAccount(candidate.address);
  if (account.id !== candidate.id || candidate.type !== "watch") {
    throw new Error("Invalid watch-only account removal identity");
  }
  let outcome: RemoveWatchOnlyAccountResult["outcome"] = "already-removed";
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const before = await readAccountRegistryInTransaction(transaction);
    const persisted = before.accounts.find(({ id }) => id === account.id);
    if (!persisted) return;
    if (persisted.type !== "watch" || persisted.address !== account.address) {
      throw new Error("Watch-only account removal scope mismatch");
    }
    await cancelPendingAccountActivationInTransaction(transaction, [
      account.id,
    ]);
    await reselectBeforeRemovalInTransaction(transaction, {
      excludeAccountIds: [account.id],
    });
    const deleted = await transaction.runAsync(
      `DELETE FROM accounts
       WHERE id = $id AND type = 'watch' AND address = $address`,
      { $id: account.id, $address: account.address },
    );
    if (deleted.changes !== 1) {
      throw new Error("Watch-only account removal compare-and-delete failed");
    }
    const after = await readAccountRegistryInTransaction(transaction);
    if (after.accounts.some(({ id }) => id === account.id)) {
      throw new Error("Watch-only account remained admitted after removal");
    }
    outcome = "removed";
  });
  return Object.freeze({ outcome });
}

function sameWatchOnlyAccount(
  left: WatchOnlyAccount,
  right: WatchOnlyAccount,
): boolean {
  return (
    left.id === right.id &&
    left.type === right.type &&
    left.address === right.address
  );
}
