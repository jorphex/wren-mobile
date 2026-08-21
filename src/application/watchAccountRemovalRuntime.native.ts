import type { SQLiteDatabase } from "expo-sqlite";

import { removeWatchOnlyAccount } from "../adapters/sqlite/watchOnlyAccounts";
import type { WatchOnlyAccount } from "../domain/account";
import { createProductionAccountRemovalNativeBoundary } from "./accountRemovalNativeBoundary.native";
import { createProductionAccountRemovalAuthority } from "./accountRemovalRuntime.native";
import { notifyAccountRegistryChanged } from "./accountRegistryEvents";
import { readPersistedVaultReconciliationSnapshot } from "./nativeSecretAccountAdmission";
import type { WatchAccountRemovalDependencies } from "./watchAccountRemoval";

export function createWatchAccountRemovalDependencies(
  database: SQLiteDatabase,
): WatchAccountRemovalDependencies {
  const native = createProductionAccountRemovalNativeBoundary();
  return Object.freeze({
    authority: createProductionAccountRemovalAuthority(database),
    beginTransition: () => native.beginTransition(),
    remove: (account: WatchOnlyAccount) =>
      removeWatchOnlyAccount(database, account),
    readReconciliationSnapshot: () =>
      readPersistedVaultReconciliationSnapshot(database),
    notifyCommitted: notifyAccountRegistryChanged,
  });
}
