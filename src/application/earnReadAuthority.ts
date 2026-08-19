import type { SQLiteDatabase } from "expo-sqlite";

import { computeRpcConfigFingerprint } from "../adapters/rpc/router";
import { readEvmChainRegistryInTransaction } from "../adapters/sqlite/chains";
import { readAccountRegistryInTransaction } from "../adapters/sqlite/accountRegistry";
import type { Account } from "../domain/account";
import type { EvmChainConfig } from "../domain/chain";
import {
  EARN_CATALOG_VERSION,
  getEarnVariants,
  getEarnVault,
} from "../domain/earn";
import type { EarnVaultPositionSnapshot } from "../domain/earnPosition";
import {
  revalidatePublicReadAccount,
  revalidatePublicReadChain,
} from "./publicReadAuthority";

export interface EarnReadAuthoritySnapshot {
  readonly accounts: readonly Account[];
  readonly selectedAccount: Account | null;
  readonly chains: readonly EvmChainConfig[];
  readonly selectedChain: EvmChainConfig;
}

export interface EarnPositionAuthority {
  readonly identity: string;
  readonly account: Account;
  readonly chain: EvmChainConfig;
  readonly vaultId: string;
}

/** Reads accounts and the complete chain registry in one exclusive snapshot. */
export async function readEarnReadAuthoritySnapshot(
  database: SQLiteDatabase,
): Promise<EarnReadAuthoritySnapshot> {
  let result: EarnReadAuthoritySnapshot | undefined;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const accounts = await readAccountRegistryInTransaction(transaction);
    const registry = await readEvmChainRegistryInTransaction(transaction);
    result = Object.freeze({
      accounts: accounts.accounts,
      selectedAccount: accounts.selected,
      chains: registry.chains,
      selectedChain: registry.selected,
    });
  });
  if (!result) throw new Error("Unable to read Earn authority");
  return result;
}

/**
 * Owns the complete account, chain configuration, and local vault identity
 * that may produce one rendered position.
 */
export function createEarnPositionAuthority(
  accountCandidate: Account,
  chainCandidate: EvmChainConfig,
  vaultIdCandidate: string,
): EarnPositionAuthority {
  const account = revalidatePublicReadAccount(accountCandidate);
  const chain = revalidatePublicReadChain(chainCandidate);
  const vault = getEarnVault(vaultIdCandidate);
  const variants = getEarnVariants(vaultIdCandidate);
  if (!vault || !variants || vault.chainId !== chain.id) {
    throw new Error("Invalid Earn position authority");
  }
  const accountIdentity =
    account.type === "watch"
      ? [account.id, account.type, account.address]
      : [
          account.id,
          account.type,
          account.address,
          account.vaultId,
          account.derivationPath,
        ];
  const chainIdentity = {
    id: chain.id,
    name: chain.name,
    nativeCurrency: chain.nativeCurrency,
    explorer: chain.explorer ?? null,
    rpcConfigFingerprint: computeRpcConfigFingerprint({
      chainId: chain.id,
      endpoints: chain.rpcEndpoints,
    }),
    rpcEndpoints: chain.rpcEndpoints,
    source: chain.source,
    enabled: chain.enabled,
    testnet: chain.testnet,
  };
  const vaultIdentity = {
    catalogVersion: EARN_CATALOG_VERSION,
    vault,
    variants,
  };
  return Object.freeze({
    identity: JSON.stringify({
      account: accountIdentity,
      chain: chainIdentity,
      vault: vaultIdentity,
    }),
    account,
    chain,
    vaultId: vault.id,
  });
}

export function sameEarnPositionAuthority(
  left: EarnPositionAuthority | undefined,
  right: EarnPositionAuthority | undefined,
): boolean {
  return left?.identity === right?.identity;
}

/** Requires both the producing authority and every retained catalog identity. */
export function isEarnPositionSnapshotCurrent(
  snapshot: EarnVaultPositionSnapshot,
  producingAuthority: EarnPositionAuthority,
  currentAuthority: EarnPositionAuthority,
): boolean {
  if (!sameEarnPositionAuthority(producingAuthority, currentAuthority)) {
    return false;
  }
  const vault = getEarnVault(currentAuthority.vaultId);
  const variants = getEarnVariants(currentAuthority.vaultId);
  return Boolean(
    vault &&
    variants &&
    snapshot.kind === "yearn-vault-position" &&
    snapshot.catalogVersion === EARN_CATALOG_VERSION &&
    snapshot.vaultId === vault.id &&
    snapshot.chainId === currentAuthority.chain.id &&
    snapshot.vaultAddress === vault.address &&
    snapshot.accountAddress === currentAuthority.account.address &&
    snapshot.assetAddress === vault.asset.address &&
    snapshot.variants.length === variants.length &&
    snapshot.variants.every((variant, index) => {
      const policy = variants[index];
      if (!policy) return false;
      return (
        variant.id === policy.id &&
        variant.address === policy.address &&
        variant.assetAddress === policy.asset.address
      );
    }),
  );
}

/** Atomically proves that a completed read still has its exact live authority. */
export async function hasCurrentEarnPositionAuthority(
  database: SQLiteDatabase,
  expected: EarnPositionAuthority,
): Promise<boolean> {
  const current = await readEarnReadAuthoritySnapshot(database);
  if (current.selectedAccount?.id !== expected.account.id) return false;
  const account = current.accounts.find(({ id }) => id === expected.account.id);
  const chain = current.chains.find(({ id }) => id === expected.chain.id);
  if (!account || !chain?.enabled) return false;
  try {
    return sameEarnPositionAuthority(
      expected,
      createEarnPositionAuthority(account, chain, expected.vaultId),
    );
  } catch {
    return false;
  }
}
