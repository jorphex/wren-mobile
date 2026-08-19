import type { SQLiteDatabase } from "expo-sqlite";

import {
  createWatchOnlyAccount,
  type WatchOnlyAccount,
} from "../../domain/account";
import { selectFirstAccountIfUnsetInTransaction } from "./accountRegistry";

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
