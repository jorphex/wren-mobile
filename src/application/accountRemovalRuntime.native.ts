import type { SQLiteDatabase } from "expo-sqlite";

import WrenVaultModule from "../../modules/wren-vault";
import {
  getWalletConnectTransport,
  type WalletConnectTransport,
} from "../adapters/walletConnect/client";
import { readEvmChainRegistry } from "../adapters/sqlite/chains";
import { readAccountRegistry } from "../adapters/sqlite/accountRegistry";
import {
  createAccountRemovalPersistence,
  type AccountRemovalAuthority,
  type AccountRemovalDependencies,
} from "./accountRemoval";
import { createAccountRemovalAuthority } from "./accountRemovalAuthority";
import { createProductionAccountRemovalNativeBoundary } from "./accountRemovalNativeBoundary.native";
import { notifyAccountRegistryChanged } from "./accountRegistryEvents";

const PROJECT_ID = /^[0-9a-f]{32}$/i;

function configuredProjectId(): string | undefined {
  const candidate = process.env.EXPO_PUBLIC_WALLETCONNECT_PROJECT_ID?.trim();
  return candidate && PROJECT_ID.test(candidate) ? candidate : undefined;
}

export function createProductionAccountRemovalAuthority(
  database: SQLiteDatabase,
): AccountRemovalAuthority {
  const projectId = configuredProjectId();
  const qualificationBuild = WrenVaultModule.qualificationBuild === true;
  return createAccountRemovalAuthority({
    projectId,
    readRegistry: () => readAccountRegistry(database),
    async readEnabledChainIds() {
      return Object.freeze(
        (await readEvmChainRegistry(database)).chains
          .filter((chain) => chain.enabled)
          .map((chain) => chain.id),
      );
    },
    getTransport: (candidateProjectId: string) =>
      getWalletConnectTransport(
        candidateProjectId,
        qualificationBuild,
      ) as Promise<WalletConnectTransport>,
  });
}

export function createProductionAccountRemovalDependencies(
  database: SQLiteDatabase,
  options: Readonly<{ deferNativeStatusPublication?: boolean }> = {},
): AccountRemovalDependencies {
  return Object.freeze({
    persistence: createAccountRemovalPersistence(database),
    authority: createProductionAccountRemovalAuthority(database),
    native: createProductionAccountRemovalNativeBoundary(
      options.deferNativeStatusPublication === true,
    ),
    notifyCommitted: notifyAccountRegistryChanged,
  });
}
