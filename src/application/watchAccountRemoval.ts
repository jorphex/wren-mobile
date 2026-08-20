import type { RemoveWatchOnlyAccountResult } from "../adapters/sqlite/watchOnlyAccounts";
import type { WatchOnlyAccount } from "../domain/account";
import type { VaultReconciliationSnapshot } from "../ports/vault";
import type {
  AccountRemovalAuthority,
  AccountRemovalNativeTransition,
} from "./accountRemoval";

export interface WatchAccountRemovalDependencies {
  readonly authority: AccountRemovalAuthority;
  beginTransition(): Promise<AccountRemovalNativeTransition>;
  remove(account: WatchOnlyAccount): Promise<RemoveWatchOnlyAccountResult>;
  readReconciliationSnapshot(): Promise<VaultReconciliationSnapshot>;
  notifyCommitted(): void;
}

/** Removes a watch account while fencing selected native and WalletConnect authority. */
export async function removeWatchAccount(
  dependencies: WatchAccountRemovalDependencies,
  account: WatchOnlyAccount,
): Promise<RemoveWatchOnlyAccountResult> {
  const transition = await dependencies.beginTransition();
  let committed = false;
  let withdrawn = false;
  try {
    if ((await dependencies.authority.readSelectedAccountId()) === account.id) {
      const proof = await dependencies.authority.withdrawAccount(account);
      if (
        proof.scope !== "account" ||
        proof.accountId !== account.id ||
        proof.withdrawn !== true
      ) {
        throw new Error("Watch account authority withdrawal was invalid");
      }
      withdrawn = true;
    }
    const result = await transition.mutate(async () => {
      const removal = await dependencies.remove(account);
      committed = removal.outcome === "removed";
      return removal;
    });
    await transition.reconcileCommitted(
      dependencies.readReconciliationSnapshot,
    );
    await transition.finish();
    return result;
  } catch (error) {
    if (withdrawn && !committed) {
      try {
        await transition.mutate(async () => undefined);
        await dependencies.authority.restoreAccount(account);
      } catch {
        // Failed restoration stays default-deny; the persisted account remains.
      }
    }
    try {
      await transition.abort();
    } catch {
      // Preserve the original transition failure.
    }
    throw error;
  } finally {
    if (committed) dependencies.notifyCommitted();
  }
}
