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
  return admitNativeCreatedAccountAndRefresh(
    database,
    await nativeVault.createSeed(wordCount),
    nativeAuthorityCoordinator,
  );
}

export async function createPrivateKeyAccount(
  database: SQLiteDatabase,
): Promise<SecretAccountAdmissionResult> {
  return admitNativeCreatedAccountAndRefresh(
    database,
    await nativeVault.createPrivateKey(),
    nativeAuthorityCoordinator,
  );
}

export async function importMnemonicAccount(
  database: SQLiteDatabase,
): Promise<SecretAccountAdmissionResult> {
  return admitNativeCreatedAccountAndRefresh(
    database,
    await nativeVault.importMnemonic(),
    nativeAuthorityCoordinator,
  );
}

export async function importPrivateKeyAccount(
  database: SQLiteDatabase,
): Promise<SecretAccountAdmissionResult> {
  return admitNativeCreatedAccountAndRefresh(
    database,
    await nativeVault.importPrivateKey(),
    nativeAuthorityCoordinator,
  );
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
  return admitNativeCreatedAccountAndRefresh(
    database,
    await nativeVault.recoverInterrupted(vaultId),
    nativeAuthorityCoordinator,
  );
}

export async function verifySeedBackup(
  database: SQLiteDatabase,
  vaultId: string,
) {
  return verifyNativeSeedBackupAndRefresh(
    database,
    vaultId,
    nativeVault.verifySeedBackup,
    nativeAuthorityCoordinator,
  );
}
