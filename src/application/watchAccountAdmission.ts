import type { SQLiteDatabase } from "expo-sqlite";

import { saveWatchOnlyAccount } from "../adapters/sqlite/watchOnlyAccounts";
import type { WatchOnlyAccount } from "../domain/account";
import { notifyAccountRegistryChanged } from "./accountRegistryEvents";
import { withAccountMutationGate } from "./accountMutationGate";

/** Admits one watch-only account and publishes its committed registry change. */
export async function admitWatchOnlyAccount(
  database: SQLiteDatabase,
  account: WatchOnlyAccount,
  label?: string,
): Promise<void> {
  await withAccountMutationGate(async () => {
    await saveWatchOnlyAccount(database, account, label);
    notifyAccountRegistryChanged();
  });
}
