import type { SQLiteDatabase } from "expo-sqlite";

import {
  admitSecretAccount,
  listAdmittedSigners,
  listManagedVaultAccountSnapshots,
} from "../adapters/sqlite/secretAccounts";
import { recordVaultBackupOrigin } from "../adapters/sqlite/vaultBackupOrigin";
import type { VaultBackupOrigin } from "../domain/vaultBackupOrigin";
import { readEvmChainRegistryInTransaction } from "../adapters/sqlite/chains";
import { readAccountRegistryInTransaction } from "../adapters/sqlite/accountRegistry";
import { computeRpcConfigFingerprint } from "../adapters/rpc/router";
import { readPendingAccountActivation } from "../adapters/sqlite/pendingAccountActivation";
import { buildVaultReconciliationSnapshot } from "../adapters/nativeVault/secretFlow";
import { createSecretAccount, type SecretAccount } from "../domain/account";
import type {
  NativeSecretFlowResult,
  VaultReconciliationSnapshot,
  VaultReconciliationResult,
} from "../ports/vault";
import {
  NativeAuthorityCoordinator,
  NativeAuthorityTransition,
} from "./nativeAuthorityCoordinator";
import { notifyAccountRegistryChanged } from "./accountRegistryEvents";
import {
  withAccountMutationGate,
  type AccountMutationLease,
} from "./accountMutationGate";
import { PendingAccountActivationRequiredError } from "./pendingAccountActivationError";

export type SecretAccountAdmissionResult =
  | { readonly outcome: "admitted"; readonly account: SecretAccount }
  | { readonly outcome: "cancelled" };

/** Public metadata committed, but native authority has not yet confirmed the committed snapshot. */
export class NativeSecretAccountSettlementPendingError extends Error {
  readonly code = "account-settlement-pending" as const;

  constructor(
    readonly account: SecretAccount,
    options?: ErrorOptions,
  ) {
    super(
      "The account was saved, but secure setup still needs to finish",
      options,
    );
    this.name = "NativeSecretAccountSettlementPendingError";
  }
}

type Reconciler =
  | NativeAuthorityCoordinator
  | NativeAuthorityTransition
  | ((
      snapshot: VaultReconciliationSnapshot,
    ) => Promise<VaultReconciliationResult>);

export async function admitNativeCreatedAccount(
  database: SQLiteDatabase,
  result: NativeSecretFlowResult,
  lease?: AccountMutationLease,
): Promise<SecretAccountAdmissionResult> {
  return withAccountMutationGate(async () => {
    if (result.outcome === "cancelled") {
      return Object.freeze({ outcome: "cancelled" });
    }
    if (result.outcome !== "created") {
      throw new Error("Native vault did not create an account");
    }

    const account = createSecretAccount({
      type: result.accountType,
      address: result.address,
      vaultId: result.vaultId,
      derivationPath: result.derivationPath,
    });
    await admitSecretAccount(database, account);
    return Object.freeze({ outcome: "admitted", account });
  }, lease);
}

export async function admitNativeCreatedAccountAndRefresh(
  database: SQLiteDatabase,
  result: NativeSecretFlowResult,
  coordinator: Reconciler,
  lease?: AccountMutationLease,
): Promise<SecretAccountAdmissionResult> {
  return withAccountMutationGate(async (activeLease) => {
    let committedAccount: SecretAccount | undefined;
    try {
      const admission =
        coordinator instanceof NativeAuthorityTransition
          ? await coordinator.mutate(async () => {
              const committed = await admitNativeCreatedAccount(
                database,
                result,
                activeLease,
              );
              if (committed.outcome === "admitted") {
                committedAccount = committed.account;
              }
              return committed;
            })
          : await admitNativeCreatedAccount(database, result, activeLease);
      if (admission.outcome !== "admitted") return admission;
      committedAccount = admission.account;
      await refreshNativeAdmissions(database, coordinator);
      return admission;
    } catch (cause) {
      if (committedAccount) {
        throw new NativeSecretAccountSettlementPendingError(committedAccount, {
          cause,
        });
      }
      throw cause;
    } finally {
      if (committedAccount) notifyAccountRegistryChanged();
    }
  }, lease);
}

/**
 * Runs one secret-account flow while its native authority remains exclusively locked.
 *
 * Android may suspend the flow for authentication or a document picker. The transition fences
 * lifecycle reconciliation until the native outcome, public admission, and committed snapshot
 * have all settled.
 */
export async function runNativeSecretAccountMutation(
  database: SQLiteDatabase,
  operation: "create-or-import" | "recover-interrupted",
  flow: (
    transition: NativeAuthorityTransition,
  ) => Promise<NativeSecretFlowResult>,
  coordinator: NativeAuthorityCoordinator,
  assertNoRecoverableVault: (reconciliation: VaultReconciliationResult) => void,
  origin?: VaultBackupOrigin,
): Promise<SecretAccountAdmissionResult> {
  return withAccountMutationGate(async (lease) => {
    let admittedAccount: SecretAccount | undefined;
    const pendingActivation = await readPendingAccountActivation(database);
    if (pendingActivation !== null) {
      throw new PendingAccountActivationRequiredError(pendingActivation);
    }
    const transition = await coordinator.beginLockedTransition();
    try {
      const reconciliation = await transition.reconcileCommitted(() =>
        readPersistedVaultReconciliationSnapshot(database),
      );
      if (operation === "create-or-import") {
        assertNoRecoverableVault(reconciliation);
      }
      const admission = await admitNativeCreatedAccountAndRefresh(
        database,
        await flow(transition),
        transition,
        lease,
      );
      if (admission.outcome === "admitted") {
        admittedAccount = admission.account;
        if (origin !== undefined) {
          // Presentation-only provenance: a failed record falls back to the
          // historical visible reminder instead of failing the account flow.
          await recordVaultBackupOrigin(
            database,
            admittedAccount.vaultId,
            origin,
          ).catch(() => {});
        }
      }
      // A cancellation can preserve (or intentionally discard) a native recovery candidate.
      // Reconcile that terminal state before allowing lifecycle readers back in.
      if (admission.outcome === "cancelled") {
        await transition.reconcileCommitted(() =>
          readPersistedVaultReconciliationSnapshot(database),
        );
      }
      await transition.finish();
      return admission;
    } catch (error) {
      try {
        await transition.abort();
      } catch {
        // The triggering error remains authoritative; the coordinator has already invalidated.
      }
      // A refresh failure after a committed admission still carries the account;
      // record its provenance there too, so the reminder rule never
      // misfires on the one path where refresh could not settle.
      const settledAccount =
        admittedAccount ??
        (error instanceof NativeSecretAccountSettlementPendingError
          ? error.account
          : undefined);
      if (settledAccount && origin !== undefined) {
        await recordVaultBackupOrigin(
          database,
          settledAccount.vaultId,
          origin,
        ).catch(() => {});
      }
      if (
        admittedAccount &&
        !(error instanceof NativeSecretAccountSettlementPendingError)
      ) {
        throw new NativeSecretAccountSettlementPendingError(admittedAccount, {
          cause: error,
        });
      }
      throw error;
    }
  });
}

/**
 * Keeps a native UI operation bound to the exact public authority snapshot it preflighted.
 *
 * The operation itself can suspend for Android authentication. Lifecycle readers stay fenced
 * until the terminal native outcome has been followed by one committed reconciliation.
 */
export async function runNativeAuthoritySnapshotOperation<Result>(
  database: SQLiteDatabase,
  coordinator: NativeAuthorityCoordinator,
  operation: (transition: NativeAuthorityTransition) => Promise<Result>,
): Promise<Result> {
  const transition = await coordinator.beginLockedTransition();
  try {
    await transition.reconcileCommitted(() =>
      readPersistedVaultReconciliationSnapshot(database),
    );
    const result = await operation(transition);
    await transition.reconcileCommitted(() =>
      readPersistedVaultReconciliationSnapshot(database),
    );
    await transition.finish();
    return result;
  } catch (error) {
    try {
      await transition.abort();
    } catch {
      // The operation failure remains authoritative; the coordinator invalidated first.
    }
    throw error;
  }
}

export async function verifyNativeSeedBackupAndRefresh(
  database: SQLiteDatabase,
  vaultId: string,
  verify: (vaultId: string) => Promise<NativeSecretFlowResult>,
  coordinator: Reconciler,
  lease?: AccountMutationLease,
): Promise<{ readonly outcome: "verified" | "cancelled" }> {
  return withAccountMutationGate(async () => {
    const result = await verify(vaultId);
    if (result.outcome === "cancelled") {
      return Object.freeze({ outcome: "cancelled" });
    }
    if (result.outcome !== "completed") {
      throw new Error("Native vault did not verify a seed backup");
    }

    const reconciliation = await refreshNativeAdmissions(database, coordinator);
    if (reconciliation.pendingBackupVaultIds.includes(vaultId)) {
      throw new Error("Native seed backup verification was not durable");
    }
    return Object.freeze({ outcome: "verified" });
  }, lease);
}

async function refreshNativeAdmissions(
  database: SQLiteDatabase,
  coordinator: Reconciler,
) {
  if (coordinator instanceof NativeAuthorityTransition) {
    return coordinator.reconcileCommitted(() =>
      readPersistedVaultReconciliationSnapshot(database),
    );
  }
  if (!(coordinator instanceof NativeAuthorityCoordinator)) {
    return coordinator(
      await readPersistedVaultReconciliationSnapshot(database),
    );
  }
  return coordinator.reconcileCurrent(() =>
    readPersistedVaultReconciliationSnapshot(database),
  );
}

export async function readPersistedVaultReconciliationSnapshot(
  database: SQLiteDatabase,
): Promise<VaultReconciliationSnapshot> {
  const read = async (reader: SQLiteDatabase) => {
    const [
      admittedSigners,
      managedVaultSnapshots,
      chainRegistry,
      accountRegistry,
    ] = await Promise.all([
      listAdmittedSigners(reader),
      listManagedVaultAccountSnapshots(reader),
      readEvmChainRegistryInTransaction(reader),
      readAccountRegistryInTransaction(reader),
    ]);
    const selectedChainAuthority = Object.freeze({
      chainId: chainRegistry.selected.id,
      configFingerprint: computeRpcConfigFingerprint({
        chainId: chainRegistry.selected.id,
        endpoints: chainRegistry.selected.rpcEndpoints,
      }) as `0x${string}`,
    });
    const candidate = buildVaultReconciliationSnapshot(
      managedVaultSnapshots.map((snapshot) => ({
        vaultId: snapshot.vault.vaultId,
        accountType: snapshot.vault.type,
        deleting: snapshot.vault.deletionRequestedAt !== null,
        admittedSigners: snapshot.accounts.map((account) => ({
          vaultId: account.vaultId,
          accountType: account.type,
          address: account.address.toLowerCase(),
          derivationPath: account.derivationPath,
        })),
      })),
      accountRegistry.selected?.type === "watch"
        ? null
        : accountRegistry.selected
          ? {
              vaultId: accountRegistry.selected.vaultId,
              accountType: accountRegistry.selected.type,
              address: accountRegistry.selected.address.toLowerCase(),
              derivationPath: accountRegistry.selected.derivationPath,
            }
          : null,
      selectedChainAuthority,
      [
        ...accountRegistry.accounts.map((account) =>
          account.address.toLowerCase(),
        ),
        ...managedVaultSnapshots.flatMap((snapshot) =>
          snapshot.accounts.map((account) => account.address.toLowerCase()),
        ),
      ]
        .sort()
        .filter(
          (address, index, addresses) => address !== addresses[index - 1],
        ),
    );
    if (!sameVaultAdmissions(candidate.operationalSigners, admittedSigners)) {
      throw new Error("Persisted operational signer inventory mismatch");
    }
    return candidate;
  };
  if (typeof database.withExclusiveTransactionAsync !== "function") {
    return read(database);
  }
  let snapshot: VaultReconciliationSnapshot | undefined;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    snapshot = await read(
      typeof transaction.getAllAsync === "function" ? transaction : database,
    );
  });
  if (!snapshot)
    throw new Error("Persisted vault reconciliation snapshot is missing");
  return snapshot;
}

function sameVaultAdmissions(
  left: VaultReconciliationSnapshot["operationalSigners"],
  right: readonly SecretAccount[],
) {
  return (
    left.length === right.length &&
    left.every((admission, index) => {
      const account = right[index];
      return (
        admission.vaultId === account?.vaultId &&
        admission.accountType === account.type &&
        admission.address === account.address.toLowerCase() &&
        admission.derivationPath === account.derivationPath
      );
    })
  );
}
