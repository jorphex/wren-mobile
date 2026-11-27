import type { SQLiteDatabase } from "expo-sqlite";

import type { WalletConnectChainHandler } from "../adapters/walletConnect/client";
import type { Eip155ChainId } from "../domain/chain";
import { readChainRegistry, selectActiveChain } from "./chainRegistry";
import type { NativeAuthorityCoordinator } from "./nativeAuthorityCoordinator";

export const WALLET_CONNECT_CHAIN_SELECTION = Symbol(
  "WalletConnect chain selection",
);

type ChainSwitchReview = Readonly<{
  requester: Parameters<
    WalletConnectChainHandler["switchChain"]
  >[0]["requester"];
  chainId: Eip155ChainId;
  chainName: string;
}>;

export function createWalletConnectChainHandler(
  database: SQLiteDatabase,
  nativeAuthority: NativeAuthorityCoordinator,
  confirmSwitch: (review: ChainSwitchReview) => Promise<boolean>,
): WalletConnectChainHandler {
  return Object.freeze<WalletConnectChainHandler>({
    async switchChain({ chainId, requester, assertCurrent }) {
      const registry = await readChainRegistry(database);
      const chain = registry.chains.find(
        ({ id, enabled }) => id === chainId && enabled,
      );
      if (!chain) return "unknown-chain";
      assertCurrent();
      if (registry.selected.id === chainId) return "approved";
      if (
        !(await confirmSwitch({
          requester,
          chainId: chain.id,
          chainName: chain.name,
        }))
      ) {
        return "rejected";
      }
      assertCurrent();
      await selectActiveChain(database, nativeAuthority, chain.id, {
        origin: WALLET_CONNECT_CHAIN_SELECTION,
        beforeCommit: assertCurrent,
      });
      assertCurrent();
      return (await readChainRegistry(database)).selected.id === chainId
        ? "approved"
        : "unavailable";
    },
  });
}
