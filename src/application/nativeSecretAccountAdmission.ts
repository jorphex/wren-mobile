import type { SQLiteDatabase } from "expo-sqlite";

import {
  admitSecretAccount,
  listAdmittedSigners,
  listManagedVaultAccountSnapshots,
} from "../adapters/sqlite/secretAccounts";
import { readEvmChainRegistryInTransaction } from "../adapters/sqlite/chains";
import { readAccountRegistryInTransaction } from "../adapters/sqlite/accountRegistry";
import { computeRpcConfigFingerprint } from "../adapters/rpc/router";
import { buildVaultReconciliationSnapshot } from "../adapters/nativeVault/secretFlow";
import { createSecretAccount, type SecretAccount } from "../domain/account";
import type {
  NativeSecretFlowResult,
  VaultReconciliationSnapshot,
  VaultReconciliationResult,
} from "../ports/vault";
import { NativeAuthorityCoordinator } from "./nativeAuthorityCoordinator";
import { notifyAccountRegistryChanged } from "./accountRegistryEvents";
import {
  withAccountMutationGate,
  type AccountMutationLease,
} from "./accountMutationGate";

export type SecretAccountAdmissionResult =
  | { readonly outcome: "admitted"; readonly account: SecretAccount }
  | { readonly outcome: "cancelled" };

type Reconciler =
  | NativeAuthorityCoordinator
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
    const admission = await admitNativeCreatedAccount(
      database,
      result,
      activeLease,
    );
    if (admission.outcome !== "admitted") return admission;
    try {
      await refreshNativeAdmissions(database, coordinator);
      return admission;
    } finally {
      notifyAccountRegistryChanged();
    }
  }, lease);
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
