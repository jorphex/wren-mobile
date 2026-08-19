import type { SQLiteDatabase } from "expo-sqlite";

import {
  readAccountRegistry as readPersistedAccountRegistry,
  setSelectedAccountIfCurrent,
  type AccountRegistrySnapshot,
} from "../adapters/sqlite/accountRegistry";
import type { WalletConnectAuthorityWithdrawal } from "../adapters/walletConnect/client";
import type { Account } from "../domain/account";
import type { VaultReconciliationSnapshot } from "../ports/vault";
import { NativeAuthorityCoordinator } from "./nativeAuthorityCoordinator";
import { readPersistedVaultReconciliationSnapshot } from "./nativeSecretAccountAdmission";
import {
  notifyAccountRegistryChanged,
  subscribeToAccountRegistry,
  type AccountRegistryListener,
} from "./accountRegistryEvents";

let selectionTail: Promise<void> = Promise.resolve();

export {
  notifyAccountRegistryChanged,
  subscribeToAccountRegistry,
  type AccountRegistryListener,
};

export interface AccountSelectionNativeTransition {
  mutate<Result>(operation: () => Promise<Result>): Promise<Result>;
  reconcileCommitted(
    readSnapshot: () => Promise<VaultReconciliationSnapshot>,
  ): Promise<unknown>;
  finish(): Promise<void>;
  abort(): Promise<void>;
}

export interface AccountSelectionDependencies {
  readRegistry(): Promise<AccountRegistrySnapshot>;
  persistSelection(
    expectedAccountId: Account["id"],
    nextAccountId: Account["id"],
  ): Promise<void>;
  beginNativeTransition(): Promise<AccountSelectionNativeTransition>;
  withdrawWalletConnect(
    expectedAccountId: Account["id"],
  ): Promise<WalletConnectAuthorityWithdrawal>;
  restoreWalletConnect(expectedAccountId: Account["id"]): Promise<void>;
  readReconciliationSnapshot(): Promise<VaultReconciliationSnapshot>;
  notifyCommitted(): void;
}

export async function readAccountRegistry(
  database: SQLiteDatabase,
): Promise<AccountRegistrySnapshot> {
  return readPersistedAccountRegistry(database);
}

/**
 * Serializes an account-authority switch across native, WalletConnect, and
 * SQLite. Remote WalletConnect disconnect is deliberately not awaited after
 * its durable local-denial proof succeeds.
 */
export function selectCurrentAccount(
  database: SQLiteDatabase,
  nativeAuthority: NativeAuthorityCoordinator,
  withdrawWalletConnect: (
    expectedAccountId: Account["id"],
  ) => Promise<WalletConnectAuthorityWithdrawal>,
  restoreWalletConnect: (expectedAccountId: Account["id"]) => Promise<void>,
  nextAccountId: Account["id"],
): Promise<AccountRegistrySnapshot> {
  return enqueueSelection(() =>
    coordinateAccountSelection(
      {
        beginNativeTransition: () => nativeAuthority.beginLockedTransition(),
        notifyCommitted: notifyAccountRegistryChanged,
        persistSelection: (expected, next) =>
          setSelectedAccountIfCurrent(database, expected, next),
        readReconciliationSnapshot: () =>
          readPersistedVaultReconciliationSnapshot(database),
        readRegistry: () => readPersistedAccountRegistry(database),
        restoreWalletConnect,
        withdrawWalletConnect,
      },
      nextAccountId,
    ),
  );
}

export async function coordinateAccountSelection(
  dependencies: AccountSelectionDependencies,
  nextAccountId: Account["id"],
): Promise<AccountRegistrySnapshot> {
  const before = await dependencies.readRegistry();
  const current = before.selected;
  const next = before.accounts.find(({ id }) => id === nextAccountId);
  if (!current || !next) throw new Error("Account selection is unavailable");
  if (current.id === next.id) return before;

  const transition = await dependencies.beginNativeTransition();
  let committed = false;
  let withdrawalAttempted = false;
  try {
    withdrawalAttempted = true;
    assertWithdrawal(
      await dependencies.withdrawWalletConnect(current.id),
      current.id,
    );
    await transition.mutate(async () => {
      await dependencies.persistSelection(current.id, next.id);
      committed = true;
    });
    await transition.reconcileCommitted(
      dependencies.readReconciliationSnapshot,
    );
    await transition.finish();
    const after = await dependencies.readRegistry();
    if (after.selected?.id !== next.id) {
      throw new Error("Selected account did not remain authoritative");
    }
    return after;
  } catch (error) {
    try {
      await transition.abort();
    } catch {
      // Preserve the original failure; native remains default-deny.
    }
    if (!committed && withdrawalAttempted) {
      try {
        await dependencies.restoreWalletConnect(current.id);
      } catch {
        // Preserve the original failure. WalletConnect remains default-deny;
        // native/account persistence still retain the prior authority.
      }
    }
    throw error;
  } finally {
    if (committed) dependencies.notifyCommitted();
  }
}

function assertWithdrawal(
  proof: WalletConnectAuthorityWithdrawal,
  expectedAccountId: Account["id"],
): void {
  if (
    proof.localAuthorityDenied !== true ||
    proof.accountId !== expectedAccountId ||
    (proof.remoteDisconnect !== "not-needed" &&
      proof.remoteDisconnect !== "scheduled") ||
    !Array.isArray(proof.topics) ||
    proof.topics.some((topic) => typeof topic !== "string")
  ) {
    throw new Error("WalletConnect account withdrawal proof is invalid");
  }
}

function enqueueSelection<Result>(operation: () => Promise<Result>) {
  const previous = selectionTail;
  let release: (() => void) | undefined;
  selectionTail = new Promise<void>((resolve) => {
    release = resolve;
  });
  return previous.then(operation).finally(() => release?.());
}
