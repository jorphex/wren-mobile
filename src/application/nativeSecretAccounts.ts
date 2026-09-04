import type { SQLiteDatabase } from "expo-sqlite";

import { nativeVault } from "../adapters/nativeVault/vault";
import type {
  NativeSecretFlowResult,
  VaultReconciliationResult,
} from "../ports/vault";
import {
  readPersistedVaultReconciliationSnapshot,
  runNativeAuthoritySnapshotOperation,
  runNativeSecretAccountMutation,
  type SecretAccountAdmissionResult,
  verifyNativeSeedBackupAndRefresh,
} from "./nativeSecretAccountAdmission";
import {
  NativeAuthorityCoordinator,
  type NativeAuthorityTransition,
} from "./nativeAuthorityCoordinator";
import { withAccountMutationGate } from "./accountMutationGate";
import type { VaultBackupOrigin } from "../domain/vaultBackupOrigin";

export type { SecretAccountAdmissionResult } from "./nativeSecretAccountAdmission";
export { NativeSecretAccountSettlementPendingError } from "./nativeSecretAccountAdmission";
export { PendingAccountActivationRequiredError } from "./pendingAccountActivationError";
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
    (transition) => transition.mutate(() => nativeVault.createSeed(wordCount)),
    "created-seed",
  );
}

export async function createPrivateKeyAccount(
  database: SQLiteDatabase,
): Promise<SecretAccountAdmissionResult> {
  return mutateNativeSecretAccount(
    database,
    "create-or-import",
    (transition) => transition.mutate(() => nativeVault.createPrivateKey()),
    "created-key",
  );
}

export async function importMnemonicAccount(
  database: SQLiteDatabase,
): Promise<SecretAccountAdmissionResult> {
  return mutateNativeSecretAccount(
    database,
    "create-or-import",
    (transition) => transition.mutate(() => nativeVault.importMnemonic()),
    "imported-mnemonic",
  );
}

export async function importPrivateKeyAccount(
  database: SQLiteDatabase,
): Promise<SecretAccountAdmissionResult> {
  return mutateNativeSecretAccount(
    database,
    "create-or-import",
    (transition) => transition.mutate(() => nativeVault.importPrivateKey()),
    "imported-key",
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
    async (transition) => {
      const status = await transition.mutate(() => nativeVault.getStatus());
      if (status.canImportKeystore !== true) {
        throw new Error("Native keystore import is unavailable");
      }
      return transition.mutate(() => nativeVault.importKeystore());
    },
    "imported-keystore",
  );
}

export async function revealRecoveryPhrase(
  database: SQLiteDatabase,
  vaultId: string,
): Promise<NativeSecretFlowResult> {
  return withAccountMutationGate(() =>
    runNativeAuthoritySnapshotOperation(
      database,
      nativeAuthorityCoordinator,
      (transition) =>
        transition.mutate(() => nativeVault.revealMnemonic(vaultId)),
    ),
  );
}

export async function revealPrivateKey(
  database: SQLiteDatabase,
  vaultId: string,
): Promise<NativeSecretFlowResult> {
  return withAccountMutationGate(() =>
    runNativeAuthoritySnapshotOperation(
      database,
      nativeAuthorityCoordinator,
      (transition) =>
        transition.mutate(() => nativeVault.revealPrivateKey(vaultId)),
    ),
  );
}

export async function recoverInterruptedSecretAccount(
  database: SQLiteDatabase,
  vaultId: string,
): Promise<SecretAccountAdmissionResult> {
  return mutateNativeSecretAccount(
    database,
    "recover-interrupted",
    (transition) =>
      transition.mutate(() => nativeVault.recoverInterrupted(vaultId)),
  );
}

export async function verifySeedBackup(
  database: SQLiteDatabase,
  vaultId: string,
) {
  return withAccountMutationGate(async (lease) => {
    return runNativeAuthoritySnapshotOperation(
      database,
      nativeAuthorityCoordinator,
      (transition) =>
        verifyNativeSeedBackupAndRefresh(
          database,
          vaultId,
          (candidateVaultId) =>
            transition.mutate(() =>
              nativeVault.verifySeedBackup(candidateVaultId),
            ),
          transition,
          lease,
        ),
    );
  });
}

/**
 * Owns the complete native authority boundary for a secret-account mutation.
 *
 * The native surface may be suspended while Android authentication or a document picker is
 * visible. A lifecycle reconciliation must not republish the old SQLite snapshot during that
 * interval, otherwise it can replace the native candidate before its public admission settles.
 */
export async function mutateNativeSecretAccount(
  database: SQLiteDatabase,
  operation: "create-or-import" | "recover-interrupted",
  flow: (
    transition: NativeAuthorityTransition,
  ) => Promise<NativeSecretFlowResult>,
  /** Presentation-only provenance for the backup reminder; never required. */
  origin?: VaultBackupOrigin,
  coordinator: NativeAuthorityCoordinator = nativeAuthorityCoordinator,
): Promise<SecretAccountAdmissionResult> {
  return runNativeSecretAccountMutation(
    database,
    operation,
    flow,
    coordinator,
    (reconciliation) => requireNoRecoverableNativeVault(reconciliation),
    origin,
  );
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

/** Retries only public-to-native authority settlement; it never starts a secret flow. */
export function refreshNativeSecretAccountAuthority(
  database: SQLiteDatabase,
): Promise<VaultReconciliationResult> {
  return reconcileNativeAuthority(database);
}
