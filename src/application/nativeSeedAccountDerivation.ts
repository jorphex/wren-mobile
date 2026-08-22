import type { SQLiteDatabase } from "expo-sqlite";

import { decodeSeedAccountDerivationResult } from "../adapters/nativeVault/secretFlow";
import {
  admitDerivedSeedAccount,
  readActiveSeedVaultDerivationSnapshot,
  type ManagedVaultAccountSnapshot,
} from "../adapters/sqlite/secretAccounts";
import { createSecretAccount, type SecretAccount } from "../domain/account";
import {
  assertSeedAccountNumber,
  defaultSeedAccountNumber,
  deriveSeedAccount as deriveSeedAccountNumber,
  seedAccountDerivationFromPath,
  type SeedAccountDerivation,
} from "../domain/seedAccountDerivation";
import type {
  NativeSeedAccountDerivationPort,
  NativeSeedAccountDerivationResult,
  VaultReconciliationResult,
  VaultStatus,
} from "../ports/vault";
import {
  readPersistedVaultReconciliationSnapshot,
  runNativeAuthoritySnapshotOperation,
} from "./nativeSecretAccountAdmission";
import type { NativeAuthorityTransition } from "./nativeAuthorityCoordinator";
import { withAccountMutationGate } from "./accountMutationGate";
import { requireNoPendingAccountActivation } from "./pendingAccountActivation";

/**
 * Release gate: this must remain a literal false until authenticated native
 * derivation and its product flow are qualified together.
 */
export const DISTRIBUTION_DERIVED_SEED_ACCOUNT_DERIVATION_ENABLED = false;
/** Compatibility name retained for policy/source consumers. */
export const DERIVED_SEED_ACCOUNT_DERIVATION_ENABLED =
  DISTRIBUTION_DERIVED_SEED_ACCOUNT_DERIVATION_ENABLED;

export interface DeriveSeedAccountCommand {
  readonly vaultId: string;
  /** Omit to use the lowest unused supported number. */
  readonly accountNumber?: number;
}

export interface DerivedSeedAccountAdmission {
  readonly outcome: "derived";
  readonly account: SecretAccount;
  readonly accountNumber: number;
  readonly derivationPath: string;
}

/** Public admission committed, but its native authority snapshot still needs settlement. */
export class DerivedSeedAccountSettlementPendingError extends Error {
  readonly code = "derived-account-settlement-pending" as const;

  constructor(readonly account: SecretAccount) {
    super(
      "The derived account was saved, but secure setup still needs to finish",
    );
    this.name = "DerivedSeedAccountSettlementPendingError";
  }
}

export type DeriveSeedAccountResult =
  DerivedSeedAccountAdmission | { readonly outcome: "cancelled" };

export interface AdmittedSeedAccountDerivationRuntime {
  readonly native: NativeSeedAccountDerivationPort;
  readActiveSeedVault(vaultId: string): Promise<ManagedVaultAccountSnapshot>;
  admitDerivedSeedAccount(account: SecretAccount): Promise<void>;
  reconcile(): Promise<VaultReconciliationResult>;
  notifyAccountRegistryChanged(): void;
  requireNoPendingActivation?(): Promise<void>;
  runWithNativeAuthority?<Result>(
    operation: (transition: NativeAuthorityTransition) => Promise<Result>,
  ): Promise<Result>;
}

/** Distribution remains false; only the compile-identified qualification build may opt in. */
export function canDeriveSeedAccounts(status?: VaultStatus): boolean {
  return (
    DISTRIBUTION_DERIVED_SEED_ACCOUNT_DERIVATION_ENABLED ||
    status?.canDeriveSeedAccounts === true
  );
}

/**
 * Product entrypoint. The false literal is intentionally checked before this
 * function obtains a runtime, so a disabled build has zero database/native
 * dependency access.
 */
export async function deriveSeedAccount(
  database: SQLiteDatabase,
  command: DeriveSeedAccountCommand,
): Promise<DeriveSeedAccountResult> {
  const runtime = await productionRuntime(database);
  const status = await runtime.getStatus();
  if (!canDeriveSeedAccounts(status)) {
    throw new Error("Seed account derivation is not enabled");
  }
  return deriveAdmittedSeedAccount(runtime, command);
}

/**
 * Injected post-gate seam. It accepts only a managed seed-vault id and a
 * bounded account number; the native bridge receives only its mapped index.
 */
export async function deriveAdmittedSeedAccount(
  runtime: AdmittedSeedAccountDerivationRuntime,
  command: DeriveSeedAccountCommand,
): Promise<DeriveSeedAccountResult> {
  return withAccountMutationGate(async () => {
    await runtime.requireNoPendingActivation?.();
    let committedAccount: SecretAccount | undefined;
    const markCommitted = (account: SecretAccount) => {
      committedAccount = account;
    };
    try {
      if (!runtime.runWithNativeAuthority) {
        const outcome = await deriveAdmittedSeedAccountFlow(
          runtime,
          command,
          undefined,
          markCommitted,
        );
        if (outcome.outcome === "cancelled") return outcome;
        await runtime.reconcile();
        return outcome;
      }

      return await runtime.runWithNativeAuthority(async (transition) => {
        return deriveAdmittedSeedAccountFlow(
          runtime,
          command,
          transition,
          markCommitted,
        );
      });
    } catch (cause) {
      if (committedAccount) {
        throw new DerivedSeedAccountSettlementPendingError(committedAccount);
      }
      throw cause;
    } finally {
      if (committedAccount) runtime.notifyAccountRegistryChanged();
    }
  });
}

async function deriveAdmittedSeedAccountFlow(
  runtime: AdmittedSeedAccountDerivationRuntime,
  command: DeriveSeedAccountCommand,
  transition?: NativeAuthorityTransition,
  onCommitted?: (account: SecretAccount) => void,
): Promise<DeriveSeedAccountResult> {
  if (!transition) await runtime.reconcile();
  const before = await runtime.readActiveSeedVault(command.vaultId);
  const derivation = selectSeedAccountDerivation(before, command.accountNumber);
  const request = { vaultId: before.vault.vaultId, index: derivation.index };
  const nativeResult = transition
    ? await transition.mutate(() => runtime.native.deriveSeedAccount(request))
    : await runtime.native.deriveSeedAccount(request);
  const result = decodeSeedAccountDerivationResult(request, nativeResult);
  if (result.outcome === "cancelled") {
    return Object.freeze({ outcome: "cancelled" });
  }
  const account = createSecretAccount({
    type: "seed",
    vaultId: before.vault.vaultId,
    address: result.address,
    derivationPath: derivation.derivationPath,
  });

  // The runtime's admission re-reads the exact non-deleting seed vault and
  // child set inside one exclusive transaction before it inserts this child.
  if (transition) {
    await transition.mutate(async () => {
      await runtime.admitDerivedSeedAccount(account);
      onCommitted?.(account);
    });
  } else {
    await runtime.admitDerivedSeedAccount(account);
    onCommitted?.(account);
  }
  return Object.freeze({
    outcome: "derived",
    account,
    accountNumber: derivation.accountNumber,
    derivationPath: derivation.derivationPath,
  });
}

export function selectSeedAccountDerivation(
  snapshot: ManagedVaultAccountSnapshot,
  requestedAccountNumber: number | undefined,
): SeedAccountDerivation {
  if (
    snapshot.vault.type !== "seed" ||
    snapshot.vault.deletionRequestedAt !== null ||
    snapshot.accounts.some((account) => account.type !== "seed")
  ) {
    throw new Error("Active seed vault does not exist");
  }
  const usedAccountNumbers = snapshot.accounts.map(
    (account) =>
      seedAccountDerivationFromPath(account.derivationPath ?? "").accountNumber,
  );
  const accountNumber =
    requestedAccountNumber === undefined
      ? defaultSeedAccountNumber(usedAccountNumbers)
      : requestedAccountNumber;
  assertSeedAccountNumber(accountNumber);
  if (usedAccountNumbers.includes(accountNumber)) {
    throw new Error("Seed account number is already admitted");
  }
  return deriveSeedAccountNumber(accountNumber);
}

async function productionRuntime(
  database: SQLiteDatabase,
): Promise<
  AdmittedSeedAccountDerivationRuntime &
    Readonly<{ getStatus(): Promise<VaultStatus> }>
> {
  const [
    { nativeVault },
    { nativeAuthorityCoordinator },
    { notifyAccountRegistryChanged },
  ] = await Promise.all([
    import("../adapters/nativeVault/vault"),
    import("./nativeSecretAccounts"),
    import("./accountRegistryEvents"),
  ]);
  return Object.freeze({
    native: nativeVault,
    getStatus: () => nativeVault.getStatus(),
    readActiveSeedVault: (vaultId: string) =>
      readActiveSeedVaultDerivationSnapshot(database, vaultId),
    admitDerivedSeedAccount: (account: SecretAccount) =>
      admitDerivedSeedAccount(database, account),
    reconcile: () =>
      nativeAuthorityCoordinator.reconcileCurrent(() =>
        readPersistedVaultReconciliationSnapshot(database),
      ),
    runWithNativeAuthority: <Result>(
      operation: (transition: NativeAuthorityTransition) => Promise<Result>,
    ) =>
      runNativeAuthoritySnapshotOperation(
        database,
        nativeAuthorityCoordinator,
        operation,
      ),
    notifyAccountRegistryChanged,
    requireNoPendingActivation: () =>
      requireNoPendingAccountActivation(database),
  });
}

/** Keeps the bridge terminal type visible to future native integration tests. */
export type { NativeSeedAccountDerivationResult };
