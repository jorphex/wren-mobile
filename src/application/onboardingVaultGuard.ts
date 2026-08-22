import type { SQLiteDatabase } from "expo-sqlite";

import type { WatchOnlyAccount } from "../domain/account";
import { withAccountMutationGate } from "./accountMutationGate";
import { readPersistedVaultReconciliationSnapshot } from "./nativeSecretAccountAdmission";
import { nativeAuthorityCoordinator } from "./nativeSecretAccounts";
import { completeProductOnboarding } from "./productOnboarding";
import { admitWatchOnlyAccount } from "./watchAccountAdmission";

async function requireNoRecoverableVault(
  database: SQLiteDatabase,
): Promise<void> {
  const result = await nativeAuthorityCoordinator.reconcileCurrent(() =>
    readPersistedVaultReconciliationSnapshot(database),
  );
  if (result.recoverableVaultIds.length > 0) {
    throw new Error("Recoverable native wallet setup must finish first");
  }
}

/** Prevents every first-run completion path from bypassing a durable native vault. */
export async function completeOnboardingAfterVaultReconciliation(
  database: SQLiteDatabase,
): Promise<void> {
  await withAccountMutationGate(async () => {
    await requireNoRecoverableVault(database);
    await completeProductOnboarding(database);
  });
}

/** Admits Watch only after the same authoritative native recovery check. */
export async function admitOnboardingWatchAccount(
  database: SQLiteDatabase,
  account: WatchOnlyAccount,
  label: string,
): Promise<void> {
  await withAccountMutationGate(async (lease) => {
    await admitWatchOnlyAccount(database, account, label, lease);
  });
}
