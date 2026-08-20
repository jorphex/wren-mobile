import type { SQLiteDatabase } from "expo-sqlite";

import type { Account } from "../../domain/account";
import {
  canonicalizeAccountLabel,
  type AccountProfile,
} from "../../domain/accountProfile";

interface AccountProfileRow {
  readonly account_id: string;
  readonly label: string;
  readonly updated_at: number;
}

export async function saveAccountLabelInTransaction(
  database: SQLiteDatabase,
  accountId: Account["id"],
  candidate: string,
): Promise<AccountProfile> {
  const label = canonicalizeAccountLabel(candidate);
  const updatedAt = Date.now();
  const account = await database.getFirstAsync<{ readonly id: string }>(
    "SELECT id FROM accounts WHERE id = $accountId",
    { $accountId: accountId },
  );
  if (account?.id !== accountId)
    throw new Error("Account profile target missing");
  await database.runAsync(
    `INSERT INTO account_profiles (account_id, label, updated_at)
     VALUES ($accountId, $label, $updatedAt)
     ON CONFLICT(account_id) DO UPDATE SET
       label = excluded.label,
       updated_at = excluded.updated_at`,
    { $accountId: accountId, $label: label, $updatedAt: updatedAt },
  );
  return Object.freeze({ accountId, label, updatedAt });
}

export async function saveAccountLabel(
  database: SQLiteDatabase,
  accountId: Account["id"],
  label: string,
): Promise<AccountProfile> {
  let profile: AccountProfile | undefined;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    profile = await saveAccountLabelInTransaction(
      transaction,
      accountId,
      label,
    );
  });
  if (!profile) throw new Error("Account profile was not saved");
  return profile;
}

export async function listAccountProfiles(
  database: SQLiteDatabase,
): Promise<ReadonlyMap<Account["id"], AccountProfile>> {
  const rows = await database.getAllAsync<AccountProfileRow>(
    `SELECT account_id, label, updated_at
     FROM account_profiles
     ORDER BY account_id ASC`,
  );
  const profiles = new Map<Account["id"], AccountProfile>();
  for (const row of rows) {
    const label = canonicalizeAccountLabel(row.label);
    if (!Number.isSafeInteger(row.updated_at) || row.updated_at <= 0) {
      throw new Error("Invalid account profile timestamp");
    }
    profiles.set(
      row.account_id as Account["id"],
      Object.freeze({
        accountId: row.account_id as Account["id"],
        label,
        updatedAt: row.updated_at,
      }),
    );
  }
  return profiles;
}

export async function readAccountProfile(
  database: SQLiteDatabase,
  accountId: Account["id"],
): Promise<AccountProfile | undefined> {
  const profiles = await listAccountProfiles(database);
  return profiles.get(accountId);
}
