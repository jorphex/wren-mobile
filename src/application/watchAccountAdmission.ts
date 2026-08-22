import type { SQLiteDatabase } from "expo-sqlite";

import { saveWatchOnlyAccount } from "../adapters/sqlite/watchOnlyAccounts";
import type { WatchOnlyAccount } from "../domain/account";
import { notifyAccountRegistryChanged } from "./accountRegistryEvents";
import {
  withAccountMutationGate,
  type AccountMutationLease,
} from "./accountMutationGate";
import { readPersistedVaultReconciliationSnapshot } from "./nativeSecretAccountAdmission";
import { requireNoPendingAccountActivation } from "./pendingAccountActivation";

export type WatchAdmissionRecoveryGuard = (
  database: SQLiteDatabase,
) => Promise<void>;

const requireNoRecoverableNativeVault: WatchAdmissionRecoveryGuard = async (
  database,
) => {
  // Dynamic loading avoids making the native authority coordinator depend back on Watch
  // persistence while keeping every product caller fail-closed by default.
  const {
    nativeAuthorityCoordinator,
    NativeSecretAccountRecoveryRequiredError,
  } = await import("./nativeSecretAccounts");
  const reconciliation = await nativeAuthorityCoordinator.reconcileCurrent(() =>
    readPersistedVaultReconciliationSnapshot(database),
  );
  if (reconciliation.recoverableVaultIds.length > 0) {
    throw new NativeSecretAccountRecoveryRequiredError(
      reconciliation.recoverableVaultIds,
    );
  }
};

/** Admits one watch-only account and publishes its committed registry change. */
export async function admitWatchOnlyAccount(
  database: SQLiteDatabase,
  account: WatchOnlyAccount,
  label?: string,
  lease?: AccountMutationLease,
  recoveryGuard: WatchAdmissionRecoveryGuard = requireNoRecoverableNativeVault,
): Promise<void> {
  await withAccountMutationGate(async () => {
    await requireNoPendingAccountActivation(database);
    await recoveryGuard(database);
    await saveWatchOnlyAccount(database, account, label);
    notifyAccountRegistryChanged();
  }, lease);
}
