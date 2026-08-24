import type { SQLiteDatabase } from "expo-sqlite";

import {
  finalizeVaultDeletion,
  readManagedVaultAccountSnapshot,
  removeSeedDerivedSigner as removePersistedSeedDerivedSigner,
  requestVaultDeletion,
  type FinalizeVaultDeletionResult,
  type ManagedVault,
  type ManagedVaultAccountSnapshot,
  type RemoveSeedDerivedSignerResult,
  type RequestVaultDeletionResult,
} from "../adapters/sqlite/secretAccounts";
import { readPersistedVaultReconciliationSnapshot } from "./nativeSecretAccountAdmission";
import {
  createSecretAccount,
  type Account,
  type SecretAccount,
} from "../domain/account";
import type { VaultReconciliationSnapshot } from "../ports/vault";

export interface AccountRemovalPersistence {
  readManagedVault(
    vaultId: string,
  ): Promise<ManagedVaultAccountSnapshot | undefined>;
  removeSeedDerivedSigner(
    account: SecretAccount,
  ): Promise<RemoveSeedDerivedSignerResult>;
  requestVaultDeletion(vaultId: string): Promise<RequestVaultDeletionResult>;
  finalizeVaultDeletion(vaultId: string): Promise<FinalizeVaultDeletionResult>;
  readReconciliationSnapshot(): Promise<VaultReconciliationSnapshot>;
}

export interface AccountRemovalAuthority {
  /**
   * Returns the account currently configured for WalletConnect authority. A
   * target that is not this account must not withdraw that authority.
   */
  readSelectedAccountId(): Promise<string | null>;
  withdrawAccount(account: Account): Promise<AccountWithdrawalProof>;
  withdrawVault(
    vault: ManagedVault,
    accounts: readonly SecretAccount[],
    selectedAccount: SecretAccount,
  ): Promise<VaultWithdrawalProof>;
  /** Restores only a previously withdrawn selected account after a safe abort. */
  restoreAccount(account: Account): Promise<void>;
}

export interface AccountWithdrawalProof {
  readonly scope: "account";
  readonly accountId: string;
  readonly withdrawn: true;
}

export interface VaultWithdrawalProof {
  readonly scope: "vault";
  readonly vaultId: string;
  readonly accountIds: readonly string[];
  readonly selectedAccountId: string;
  readonly withdrawn: true;
}

export interface AccountRemovalNativeBoundary {
  /** Fences lifecycle reconciliation and clears native authority before a state transition. */
  beginTransition(): Promise<AccountRemovalNativeTransition>;
  authorizeVaultDeletion(vaultId: string): Promise<VaultDeletionAuthorization>;
  /** Maps native `deleted` and `missing` to the one idempotent completion. */
  deleteAuthorizedVault(vaultId: string): Promise<VaultDeletionCompletion>;
}

export interface AccountRemovalNativeTransition {
  mutate<Result>(operation: () => Promise<Result>): Promise<Result>;
  reconcileCommitted(
    readSnapshot: () => Promise<VaultReconciliationSnapshot>,
  ): Promise<void>;
  finish(): Promise<void>;
  abort(): Promise<void>;
}

export type VaultDeletionAuthorization =
  { readonly outcome: "authorized" } | { readonly outcome: "cancelled" };

export interface VaultDeletionCompletion {
  readonly outcome: "completed";
}

export interface AccountRemovalDependencies {
  readonly persistence: AccountRemovalPersistence;
  readonly authority: AccountRemovalAuthority;
  readonly native: AccountRemovalNativeBoundary;
  /** Publishes a committed public-registry change at the presentation boundary. */
  notifyCommitted(): void;
}

export type RemoveSeedChildResult =
  { readonly outcome: "removed" } | { readonly outcome: "already-removed" };

export type DeleteManagedVaultResult =
  | { readonly outcome: "cancelled"; readonly deletionPending: false }
  | { readonly outcome: "cancelled"; readonly deletionPending: true }
  | {
      readonly outcome: "deleted";
      readonly finalized: "deleted" | "already-deleted";
    };

export function createAccountRemovalPersistence(
  database: SQLiteDatabase,
): AccountRemovalPersistence {
  return Object.freeze({
    async readManagedVault(vaultId: string) {
      return readManagedVaultAccountSnapshot(database, vaultId);
    },
    removeSeedDerivedSigner: (account: SecretAccount) =>
      removePersistedSeedDerivedSigner(database, account),
    requestVaultDeletion: (vaultId: string) =>
      requestVaultDeletion(database, vaultId),
    finalizeVaultDeletion: (vaultId: string) =>
      finalizeVaultDeletion(database, vaultId),
    readReconciliationSnapshot: () =>
      readPersistedVaultReconciliationSnapshot(database),
  });
}

/**
 * Withdraws one non-final seed child from authority, clears native caches,
 * removes its exact public row, then reconciles even on an idempotent repeat.
 */
export async function removeSeedChild(
  dependencies: AccountRemovalDependencies,
  candidate: SecretAccount,
): Promise<RemoveSeedChildResult> {
  const account = revalidateSecretAccount(candidate);
  if (account.type !== "seed") {
    throw new Error("Only seed-derived signers can be removed independently");
  }

  const transition = await dependencies.native.beginTransition();
  let registryChanged = false;
  let removalMayBeCommitted = false;
  let withdrawnSelectedAccount: SecretAccount | undefined;
  let restoreHandled = false;
  try {
    if ((await dependencies.authority.readSelectedAccountId()) === account.id) {
      assertAccountWithdrawalProof(
        await dependencies.authority.withdrawAccount(account),
        account,
      );
      withdrawnSelectedAccount = account;
    }
    const removal = assertSeedRemovalResult(
      await transition.mutate(async () => {
        const result =
          await dependencies.persistence.removeSeedDerivedSigner(account);
        // `mutate` can still reject after this committed operation returns.
        removalMayBeCommitted = true;
        return result;
      }),
    );
    registryChanged = removal.outcome === "removed";
    await reconcileTransition(transition, dependencies.persistence);
    await transition.finish();
    return Object.freeze(removal);
  } catch (error) {
    if (!restoreHandled) {
      restoreHandled = true;
      await restoreSelectedAuthorityPreservingOriginal(
        transition,
        dependencies.authority,
        withdrawnSelectedAccount,
        removalMayBeCommitted,
      );
    }
    return abortPreservingOriginal(transition, error);
  } finally {
    if (registryChanged) dependencies.notifyCommitted();
  }
}

/**
 * Coordinates native vault deletion through irreversible public intent.
 * Native authorization occurs before intent; once intent exists, every
 * failure remains default-deny until native completion and public finalization.
 */
export async function deleteManagedVault(
  dependencies: AccountRemovalDependencies,
  candidateVaultId: string,
): Promise<DeleteManagedVaultResult> {
  if (!/^[0-9a-f]{32}$/.test(candidateVaultId)) {
    throw new Error("Invalid vault identifier");
  }
  const read =
    await dependencies.persistence.readManagedVault(candidateVaultId);
  if (!read) {
    const transition = await dependencies.native.beginTransition();
    try {
      await reconcileTransition(transition, dependencies.persistence);
      await transition.finish();
      return Object.freeze({
        outcome: "deleted",
        finalized: "already-deleted",
      });
    } catch (error) {
      return abortPreservingOriginal(transition, error);
    }
  }
  const { vault, accounts } = assertManagedVaultRead(read, candidateVaultId);
  const wasPending = vault.deletionRequestedAt !== null;

  const transition = await dependencies.native.beginTransition();
  let registryChanged = false;
  let deletionIntentMayBeCommitted = wasPending;
  let withdrawnSelectedAccount: SecretAccount | undefined;
  let restoreHandled = false;
  try {
    const selectedAccountId =
      await dependencies.authority.readSelectedAccountId();
    const selectedAccount = accounts.find(
      (account) => account.id === selectedAccountId,
    );
    if (selectedAccount) {
      assertVaultWithdrawalProof(
        await dependencies.authority.withdrawVault(
          vault,
          accounts,
          selectedAccount,
        ),
        vault,
        accounts,
        selectedAccount,
      );
      withdrawnSelectedAccount = selectedAccount;
    }
    await reconcileTransition(transition, dependencies.persistence);
    const authorization = assertVaultDeletionAuthorization(
      await dependencies.native.authorizeVaultDeletion(vault.vaultId),
    );
    if (authorization.outcome === "cancelled") {
      await reconcileTransition(transition, dependencies.persistence);
      restoreHandled = true;
      await restoreSelectedAuthorityIfCurrent(
        transition,
        dependencies.authority,
        withdrawnSelectedAccount,
        deletionIntentMayBeCommitted,
      );
      await transition.finish();
      return Object.freeze({
        outcome: "cancelled",
        deletionPending: wasPending,
      });
    }

    assertVaultDeletionRequest(
      await transition.mutate(async () => {
        const result = await dependencies.persistence.requestVaultDeletion(
          vault.vaultId,
        );
        // `mutate` can still reject after this committed operation returns.
        deletionIntentMayBeCommitted = true;
        registryChanged = result.outcome === "requested";
        return result;
      }),
      vault,
    );
    await reconcileTransition(transition, dependencies.persistence);
    assertVaultDeletionCompletion(
      await dependencies.native.deleteAuthorizedVault(vault.vaultId),
    );
    const finalized = assertVaultDeletionFinalization(
      await transition.mutate(() =>
        dependencies.persistence.finalizeVaultDeletion(vault.vaultId),
      ),
    );
    registryChanged ||= finalized === "deleted";
    await reconcileTransition(transition, dependencies.persistence);
    await transition.finish();
    return Object.freeze({ outcome: "deleted", finalized });
  } catch (error) {
    if (!restoreHandled) {
      restoreHandled = true;
      await restoreSelectedAuthorityPreservingOriginal(
        transition,
        dependencies.authority,
        withdrawnSelectedAccount,
        deletionIntentMayBeCommitted,
      );
    }
    return abortPreservingOriginal(transition, error);
  } finally {
    if (registryChanged) dependencies.notifyCommitted();
  }
}

/**
 * The no-op mutation is an epoch/currentness fence. A lifecycle-superseded
 * transition rejects it, leaving WalletConnect default-deny rather than
 * restoring authority after the app backgrounds.
 */
async function restoreSelectedAuthorityIfCurrent(
  transition: AccountRemovalNativeTransition,
  authority: AccountRemovalAuthority,
  selectedAccount: SecretAccount | undefined,
  mutationMayBeCommitted: boolean,
): Promise<void> {
  if (!selectedAccount || mutationMayBeCommitted) return;
  await transition.mutate(async () => undefined);
  await authority.restoreAccount(selectedAccount);
}

/** The original pre-intent failure remains authoritative if restoration fails. */
async function restoreSelectedAuthorityPreservingOriginal(
  transition: AccountRemovalNativeTransition,
  authority: AccountRemovalAuthority,
  selectedAccount: SecretAccount | undefined,
  mutationMayBeCommitted: boolean,
): Promise<void> {
  try {
    await restoreSelectedAuthorityIfCurrent(
      transition,
      authority,
      selectedAccount,
      mutationMayBeCommitted,
    );
  } catch {
    // Restoration failure remains default-deny; callers receive the original
    // transition/authority error and can retry from persisted authority.
  }
}

async function reconcileTransition(
  transition: AccountRemovalNativeTransition,
  persistence: AccountRemovalPersistence,
) {
  await transition.reconcileCommitted(() =>
    persistence.readReconciliationSnapshot(),
  );
}

async function abortPreservingOriginal(
  transition: AccountRemovalNativeTransition,
  error: unknown,
): Promise<never> {
  try {
    await transition.abort();
  } catch {
    // The original failure remains authoritative. A lifecycle/startup retry
    // re-enters through a fresh lock and persisted reconciliation.
  }
  throw error;
}

function revalidateSecretAccount(candidate: SecretAccount): SecretAccount {
  const account = createSecretAccount({
    type: candidate.type,
    address: candidate.address,
    vaultId: candidate.vaultId,
    derivationPath: candidate.derivationPath,
  });
  if (
    candidate.id !== account.id ||
    candidate.type !== account.type ||
    candidate.address !== account.address ||
    candidate.vaultId !== account.vaultId ||
    candidate.derivationPath !== account.derivationPath
  ) {
    throw new Error("Invalid secret account removal identity");
  }
  return account;
}

function assertManagedVaultRead(
  candidate: {
    readonly vault: ManagedVault;
    readonly accounts: readonly SecretAccount[];
  },
  expectedVaultId: string,
) {
  const vault = assertManagedVault(candidate.vault, expectedVaultId);
  if (!Array.isArray(candidate.accounts) || candidate.accounts.length === 0) {
    throw new Error("Managed vault has no exact accounts");
  }
  const accountIds = new Set<string>();
  const accounts = candidate.accounts.map((account) => {
    const validated = revalidateSecretAccount(account);
    if (validated.vaultId !== vault.vaultId || validated.type !== vault.type) {
      throw new Error("Managed vault account scope mismatch");
    }
    if (accountIds.has(validated.id)) {
      throw new Error("Managed vault account identity is duplicated");
    }
    accountIds.add(validated.id);
    return validated;
  });
  return Object.freeze({ vault, accounts: Object.freeze(accounts) });
}

function assertManagedVault(
  candidate: ManagedVault,
  expectedVaultId: string,
): ManagedVault {
  if (
    candidate.vaultId !== expectedVaultId ||
    (candidate.type !== "seed" && candidate.type !== "private-key") ||
    (candidate.deletionRequestedAt !== null &&
      (!Number.isSafeInteger(candidate.deletionRequestedAt) ||
        candidate.deletionRequestedAt <= 0))
  ) {
    throw new Error("Invalid managed vault deletion identity");
  }
  return Object.freeze({
    vaultId: candidate.vaultId,
    type: candidate.type,
    deletionRequestedAt: candidate.deletionRequestedAt,
  });
}

function assertAccountWithdrawalProof(
  proof: AccountWithdrawalProof,
  account: SecretAccount,
) {
  if (
    !hasExactKeys(proof, ["scope", "accountId", "withdrawn"]) ||
    proof.scope !== "account" ||
    proof.accountId !== account.id ||
    proof.withdrawn !== true
  ) {
    throw new Error("Account authority withdrawal proof is invalid");
  }
}

function assertVaultWithdrawalProof(
  proof: VaultWithdrawalProof,
  vault: ManagedVault,
  accounts: readonly SecretAccount[],
  selectedAccount: SecretAccount,
) {
  const expectedAccountIds = accounts.map((account) => account.id).sort();
  if (
    !hasExactKeys(proof, [
      "scope",
      "vaultId",
      "accountIds",
      "selectedAccountId",
      "withdrawn",
    ]) ||
    proof.scope !== "vault" ||
    proof.vaultId !== vault.vaultId ||
    proof.selectedAccountId !== selectedAccount.id ||
    proof.withdrawn !== true ||
    !sameStrings(proof.accountIds, expectedAccountIds)
  ) {
    throw new Error("Vault authority withdrawal proof is invalid");
  }
}

function assertSeedRemovalResult(
  result: RemoveSeedDerivedSignerResult,
): RemoveSeedChildResult {
  if (
    !hasExactKeys(result, ["outcome"]) ||
    (result.outcome !== "removed" && result.outcome !== "already-removed")
  ) {
    throw new Error("Seed-derived signer removal result is invalid");
  }
  return { outcome: result.outcome };
}

function assertVaultDeletionAuthorization(
  result: VaultDeletionAuthorization,
): VaultDeletionAuthorization {
  if (
    !hasExactKeys(result, ["outcome"]) ||
    (result.outcome !== "authorized" && result.outcome !== "cancelled")
  ) {
    throw new Error("Vault deletion authorization result is invalid");
  }
  return result;
}

function assertVaultDeletionRequest(
  result: RequestVaultDeletionResult,
  expectedVault: ManagedVault,
) {
  if (
    !hasExactKeys(result, ["outcome", "vault"]) ||
    (result.outcome !== "requested" && result.outcome !== "already-requested")
  ) {
    throw new Error("Vault deletion intent result is invalid");
  }
  const vault = assertManagedVault(result.vault, expectedVault.vaultId);
  if (vault.type !== expectedVault.type || vault.deletionRequestedAt === null) {
    throw new Error("Vault deletion intent scope is invalid");
  }
  return result;
}

function assertVaultDeletionCompletion(result: VaultDeletionCompletion) {
  if (!hasExactKeys(result, ["outcome"]) || result.outcome !== "completed") {
    throw new Error("Vault deletion did not complete");
  }
}

function assertVaultDeletionFinalization(
  result: FinalizeVaultDeletionResult,
): "deleted" | "already-deleted" {
  if (
    !hasExactKeys(result, ["outcome"]) ||
    (result.outcome !== "deleted" && result.outcome !== "already-deleted")
  ) {
    throw new Error("Vault deletion finalization result is invalid");
  }
  return result.outcome;
}

function hasExactKeys(candidate: object, expected: readonly string[]): boolean {
  if (candidate === null || typeof candidate !== "object") return false;
  const keys = Object.keys(candidate).sort();
  return sameStrings(keys, [...expected].sort());
}

function sameStrings(
  left: readonly string[],
  right: readonly string[],
): boolean {
  return (
    Array.isArray(left) &&
    left.length === right.length &&
    left.every((value, index) => value === right[index])
  );
}
