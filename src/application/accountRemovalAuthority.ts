import type { AccountRegistrySnapshot } from "../adapters/sqlite/accountRegistry";
import type { ManagedVault } from "../adapters/sqlite/secretAccounts";
import type { WalletConnectAuthorityWithdrawal } from "../adapters/walletConnect/client";
import type { Account, SecretAccount } from "../domain/account";
import type { AccountRemovalAuthority } from "./accountRemoval";

interface RemovalTransport {
  withdrawAllSessionsForCurrentAccount(
    expectedAccountId: string,
  ): Promise<WalletConnectAuthorityWithdrawal>;
  setAccount(
    account: Account | undefined,
    signingHandler: undefined,
    supportedChains: readonly string[],
  ): void;
}

export interface AccountRemovalAuthorityRuntime {
  readonly projectId: string | undefined;
  readRegistry(): Promise<AccountRegistrySnapshot>;
  readEnabledChainIds(): Promise<readonly string[]>;
  getTransport(projectId: string): Promise<RemovalTransport>;
}

function assertWithdrawal(
  candidate: WalletConnectAuthorityWithdrawal,
  expectedAccountId: string,
): void {
  if (
    candidate.localAuthorityDenied !== true ||
    candidate.accountId !== expectedAccountId ||
    !Array.isArray(candidate.topics) ||
    candidate.topics.some((topic) => typeof topic !== "string") ||
    (candidate.remoteDisconnect !== "not-needed" &&
      candidate.remoteDisconnect !== "scheduled")
  ) {
    throw new Error("WalletConnect authority withdrawal was invalid");
  }
}

/** Selected-aware WalletConnect binding for the pure removal coordinator. */
export function createAccountRemovalAuthority(
  runtime: AccountRemovalAuthorityRuntime,
): AccountRemovalAuthority {
  const withdrawSelected = async (expectedAccountId: string) => {
    const projectId = runtime.projectId;
    if (!projectId) return;
    const transport = await runtime.getTransport(projectId);
    const proof =
      await transport.withdrawAllSessionsForCurrentAccount(expectedAccountId);
    assertWithdrawal(proof, expectedAccountId);
  };

  return Object.freeze({
    async readSelectedAccountId() {
      return (await runtime.readRegistry()).selected?.id ?? null;
    },
    async withdrawAccount(account: SecretAccount) {
      await withdrawSelected(account.id);
      return Object.freeze({
        scope: "account" as const,
        accountId: account.id,
        withdrawn: true as const,
      });
    },
    async withdrawVault(
      vault: ManagedVault,
      accounts: readonly SecretAccount[],
      selectedAccount: SecretAccount,
    ) {
      if (
        selectedAccount.vaultId !== vault.vaultId ||
        !accounts.some((account) => account.id === selectedAccount.id)
      ) {
        throw new Error("Selected account is outside the vault deletion scope");
      }
      await withdrawSelected(selectedAccount.id);
      return Object.freeze({
        scope: "vault" as const,
        vaultId: vault.vaultId,
        accountIds: Object.freeze(accounts.map((account) => account.id).sort()),
        selectedAccountId: selectedAccount.id,
        withdrawn: true as const,
      });
    },
    async restoreAccount(account: Account) {
      const registry = await runtime.readRegistry();
      const selected = registry.selected;
      if (
        !selected ||
        selected.id !== account.id ||
        selected.type !== account.type ||
        selected.address !== account.address ||
        (selected.type !== "watch" &&
          account.type !== "watch" &&
          (selected.vaultId !== account.vaultId ||
            selected.derivationPath !== account.derivationPath))
      ) {
        throw new Error("Selected account authority changed");
      }
      const projectId = runtime.projectId;
      if (!projectId) return;
      const chains = await runtime.readEnabledChainIds();
      if (chains.length === 0) {
        throw new Error("WalletConnect chain authority is unavailable");
      }
      // Restoration is intentionally read-only. A later normal capability
      // refresh may reattach the native signer after every authority reread.
      (await runtime.getTransport(projectId)).setAccount(
        selected,
        undefined,
        chains,
      );
    },
  });
}
