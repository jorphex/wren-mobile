import type { SQLiteDatabase } from "expo-sqlite";

import { nativeVault } from "../adapters/nativeVault/vault";
import type {
  NativeSecretFlowResult,
  VaultReconciliationResult,
} from "../ports/vault";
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

export type NativeSecretAccountRecoveryRequiredErrorCode = "recovery-required";

/** A durable native vault must be resumed before another secret account is created or imported. */
export class NativeSecretAccountRecoveryRequiredError extends Error {
  readonly code: NativeSecretAccountRecoveryRequiredErrorCode =
    "recovery-required";
  readonly recoverableVaultIds: readonly string[];

  constructor(recoverableVaultIds: readonly string[]) {
    super("Finish interrupted native wallet recovery before adding an account");
    this.name = "NativeSecretAccountRecoveryRequiredError";
    this.recoverableVaultIds = Object.freeze([...recoverableVaultIds]);
  }
}

export async function createSeedAccount(
  database: SQLiteDatabase,
  wordCount: 12 | 24,
): Promise<SecretAccountAdmissionResult> {
  return mutateNativeSecretAccount(
    database,
    "create-or-import",
    async (lease) =>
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
  return mutateNativeSecretAccount(
    database,
    "create-or-import",
    async (lease) =>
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
  return mutateNativeSecretAccount(
    database,
    "create-or-import",
    async (lease) =>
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
  return mutateNativeSecretAccount(
    database,
    "create-or-import",
    async (lease) =>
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
  return mutateNativeSecretAccount(
    database,
    "create-or-import",
    async (lease) => {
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
    },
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
  return mutateNativeSecretAccount(
    database,
    "recover-interrupted",
    async (lease) => {
      const admission = await admitNativeCreatedAccountAndRefresh(
        database,
        await nativeVault.recoverInterrupted(vaultId),
        nativeAuthorityCoordinator,
        lease,
      );
      // Cancellation normally preserves the candidate. The same public outcome also follows an
      // explicitly authenticated discard of an irrecoverable artifact, so always republish the
      // authoritative inventory before releasing the recovery-only gate.
      if (admission.outcome === "cancelled") {
        await reconcileNativeAuthority(database);
      }
      return admission;
    },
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
  operation: "create-or-import" | "recover-interrupted",
  admit: (lease: AccountMutationLease) => Promise<SecretAccountAdmissionResult>,
): Promise<SecretAccountAdmissionResult> {
  return withAccountMutationGate(async (lease) => {
    const reconciliation = await reconcileNativeAuthority(database);
    if (operation === "create-or-import") {
      requireNoRecoverableNativeVault(reconciliation);
    }
    return admit(lease);
  });
}

/** Kept separate so every create/import entry point shares one fail-closed boundary. */
export function requireNoRecoverableNativeVault(
  reconciliation: Pick<VaultReconciliationResult, "recoverableVaultIds">,
): void {
  if (reconciliation.recoverableVaultIds.length > 0) {
    throw new NativeSecretAccountRecoveryRequiredError(
      reconciliation.recoverableVaultIds,
    );
  }
}

function reconcileNativeAuthority(
  database: SQLiteDatabase,
): Promise<VaultReconciliationResult> {
  return nativeAuthorityCoordinator.reconcileCurrent(() =>
    readPersistedVaultReconciliationSnapshot(database),
  );
}
