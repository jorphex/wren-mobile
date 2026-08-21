import type { SQLiteDatabase } from "expo-sqlite";

import { nativeVault } from "../adapters/nativeVault/vault";
import type { NativeSecretFlowResult } from "../ports/vault";
import {
  admitNativeCreatedAccountAndRefresh,
  readPersistedVaultReconciliationSnapshot,
  type SecretAccountAdmissionResult,
  verifyNativeSeedBackupAndRefresh,
} from "./nativeSecretAccountAdmission";
import { NativeAuthorityCoordinator } from "./nativeAuthorityCoordinator";
import {
  withAccountMutationGate,
  type AccountMutationLease,
} from "./accountMutationGate";

export type { SecretAccountAdmissionResult } from "./nativeSecretAccountAdmission";
export {
  classifyNativeSecretFlowFailure,
  type NativeSecretFlowFailure,
} from "./nativeSecretFlowFailure";

export const nativeAuthorityCoordinator = new NativeAuthorityCoordinator(
  nativeVault,
);

export async function createSeedAccount(
  database: SQLiteDatabase,
  wordCount: 12 | 24,
): Promise<SecretAccountAdmissionResult> {
  return mutateNativeSecretAccount(database, async (lease) =>
    admitNativeCreatedAccountAndRefresh(
      database,
      await nativeVault.createSeed(wordCount),
      nativeAuthorityCoordinator,
      lease,
    ),
  );
}

export async function createPrivateKeyAccount(
  database: SQLiteDatabase,
): Promise<SecretAccountAdmissionResult> {
  return mutateNativeSecretAccount(database, async (lease) =>
    admitNativeCreatedAccountAndRefresh(
      database,
      await nativeVault.createPrivateKey(),
      nativeAuthorityCoordinator,
      lease,
    ),
  );
}

export async function importMnemonicAccount(
  database: SQLiteDatabase,
): Promise<SecretAccountAdmissionResult> {
  return mutateNativeSecretAccount(database, async (lease) =>
    admitNativeCreatedAccountAndRefresh(
      database,
      await nativeVault.importMnemonic(),
      nativeAuthorityCoordinator,
      lease,
    ),
  );
}

export async function importPrivateKeyAccount(
  database: SQLiteDatabase,
): Promise<SecretAccountAdmissionResult> {
  return mutateNativeSecretAccount(database, async (lease) =>
    admitNativeCreatedAccountAndRefresh(
      database,
      await nativeVault.importPrivateKey(),
      nativeAuthorityCoordinator,
      lease,
    ),
  );
}

/**
 * Launches the native-owned document picker and password surface only after the complete public
 * account inventory has been reconciled. The account-mutation lease stays held through SQLite
 * admission and the post-admission reconciliation.
 */
export async function importKeystoreAccount(
  database: SQLiteDatabase,
): Promise<SecretAccountAdmissionResult> {
  return mutateNativeSecretAccount(database, async (lease) => {
    const status = await nativeVault.getStatus();
    if (status.canImportKeystore !== true) {
      throw new Error("Native keystore import is unavailable");
    }
    return admitNativeCreatedAccountAndRefresh(
      database,
      await nativeVault.importKeystore(),
      nativeAuthorityCoordinator,
      lease,
    );
  });
}

export async function revealRecoveryPhrase(
  database: SQLiteDatabase,
  vaultId: string,
): Promise<NativeSecretFlowResult> {
  await nativeAuthorityCoordinator.reconcileCurrent(() =>
    readPersistedVaultReconciliationSnapshot(database),
  );
  return nativeVault.revealMnemonic(vaultId);
}

export async function revealPrivateKey(
  database: SQLiteDatabase,
  vaultId: string,
): Promise<NativeSecretFlowResult> {
  await nativeAuthorityCoordinator.reconcileCurrent(() =>
    readPersistedVaultReconciliationSnapshot(database),
  );
  return nativeVault.revealPrivateKey(vaultId);
}

export async function recoverInterruptedSecretAccount(
  database: SQLiteDatabase,
  vaultId: string,
): Promise<SecretAccountAdmissionResult> {
  return mutateNativeSecretAccount(database, async (lease) =>
    admitNativeCreatedAccountAndRefresh(
      database,
      await nativeVault.recoverInterrupted(vaultId),
      nativeAuthorityCoordinator,
      lease,
    ),
  );
}

export async function verifySeedBackup(
  database: SQLiteDatabase,
  vaultId: string,
) {
  return withAccountMutationGate(async (lease) => {
    await reconcileNativeAuthority(database);
    return verifyNativeSeedBackupAndRefresh(
      database,
      vaultId,
      nativeVault.verifySeedBackup,
      nativeAuthorityCoordinator,
      lease,
    );
  });
}

async function mutateNativeSecretAccount(
  database: SQLiteDatabase,
  admit: (lease: AccountMutationLease) => Promise<SecretAccountAdmissionResult>,
): Promise<SecretAccountAdmissionResult> {
  return withAccountMutationGate(async (lease) => {
    await reconcileNativeAuthority(database);
    return admit(lease);
  });
}

function reconcileNativeAuthority(database: SQLiteDatabase): Promise<unknown> {
  return nativeAuthorityCoordinator.reconcileCurrent(() =>
    readPersistedVaultReconciliationSnapshot(database),
  );
}
