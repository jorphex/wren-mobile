import { useSQLiteContext } from "expo-sqlite";
import {
  createContext,
  type PropsWithChildren,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { AppState } from "react-native";

import WrenVaultModule from "../../../modules/wren-vault";
import {
  readAccountRegistryInTransaction,
  type AccountRegistrySnapshot,
} from "../../adapters/sqlite/accountRegistry";
import { readEvmChainRegistryInTransaction } from "../../adapters/sqlite/chains";
import { subscribeToAccountRegistry } from "../../application/accountRegistry";
import { subscribeToChainRegistry } from "../../application/chainRegistry";
import { useVaultLifecycle } from "../../application/useVaultLifecycle";
import { useWalletConnect } from "../../application/useWalletConnect";
import {
  supportedSessionMethods,
  type SupportedSessionMethod,
} from "../../domain/walletConnect";
import type { VaultStatus } from "../../ports/vault";

const DEFAULT_SUPPORTED_CHAINS = Object.freeze(["eip155:1"]);

type WalletConnectAuthority =
  | Readonly<{ phase: "loading" | "error" }>
  | Readonly<{
      phase: "ready";
      account: AccountRegistrySnapshot["selected"];
      supportedChains: readonly string[];
    }>;

type WalletConnectController = ReturnType<typeof useWalletConnect>;

type WalletConnectContextValue = Readonly<{
  controller: WalletConnectController;
  supportedChains: readonly string[];
  supportedMethods: readonly SupportedSessionMethod[];
  vault: ReturnType<typeof useVaultLifecycle>;
}>;

const WalletConnectContext = createContext<
  WalletConnectContextValue | undefined
>(undefined);

export function WalletConnectProvider({ children }: PropsWithChildren) {
  const database = useSQLiteContext();
  const vault = useVaultLifecycle(database);
  const observedVaultStatus =
    vault.phase === "ready" ? vault.status : undefined;
  const vaultStatusFailed = vault.phase === "error";
  const [vaultStatus, setVaultStatus] = useState<VaultStatus>();
  const [authority, setAuthority] = useState<WalletConnectAuthority>({
    phase: "loading",
  });

  useEffect(() => {
    if (!observedVaultStatus && !vaultStatusFailed) return;
    const task = setTimeout(() => setVaultStatus(observedVaultStatus), 0);
    return () => clearTimeout(task);
  }, [observedVaultStatus, vaultStatusFailed]);

  useEffect(() => {
    let mounted = true;
    let foreground = AppState.currentState === "active";
    let generation = 0;

    const load = (withdrawReadyState: boolean) => {
      const loadGeneration = ++generation;
      if (withdrawReadyState) setAuthority({ phase: "loading" });
      if (!foreground) return;

      void (async () => {
        let snapshot:
          | Readonly<{
              account: AccountRegistrySnapshot["selected"];
              supportedChains: readonly string[];
            }>
          | undefined;
        await database.withExclusiveTransactionAsync(async (transaction) => {
          const accounts = await readAccountRegistryInTransaction(transaction);
          const chains = await readEvmChainRegistryInTransaction(transaction);
          snapshot = Object.freeze({
            account: accounts.selected,
            supportedChains: Object.freeze(
              chains.chains
                .filter((chain) => chain.enabled)
                .map((chain) => chain.id),
            ),
          });
        });
        if (!snapshot) throw new Error("Wallet authority could not be read");
        return snapshot;
      })()
        .then((snapshot) => {
          if (!mounted || !foreground || loadGeneration !== generation) return;
          setAuthority({ phase: "ready", ...snapshot });
        })
        .catch(() => {
          if (!mounted || !foreground || loadGeneration !== generation) return;
          setAuthority({ phase: "error" });
        });
    };

    if (foreground) load(false);
    const unsubscribeAccounts = subscribeToAccountRegistry(() => load(true));
    const unsubscribeChains = subscribeToChainRegistry(() => load(true));
    const appStateSubscription = AppState.addEventListener(
      "change",
      (nextState) => {
        if (nextState === "active") {
          foreground = true;
          load(true);
          return;
        }
        foreground = false;
        generation += 1;
      },
    );

    return () => {
      mounted = false;
      generation += 1;
      unsubscribeAccounts();
      unsubscribeChains();
      appStateSubscription.remove();
    };
  }, [database]);

  const qualificationBuild = WrenVaultModule.qualificationBuild === true;
  const qualifiedVault =
    qualificationBuild &&
    vaultStatus !== undefined &&
    vaultStatus.qualificationBuild === true;
  const canSignPersonalMessage =
    qualifiedVault && vaultStatus.canSignPersonalMessage === true;
  const canSignEip712V3 =
    qualifiedVault && vaultStatus.canSignEip712V3 === true;
  const canSignEip712V4 =
    qualifiedVault && vaultStatus.canSignEip712V4 === true;
  const canSignNativeTransfer =
    qualifiedVault && vaultStatus.canSignNativeTransfer === true;
  const canSignContractCall =
    qualifiedVault && vaultStatus.canSignContractCall === true;
  const canExecuteWalletCalls =
    qualifiedVault && vaultStatus.canExecuteWalletCalls === true;
  const canManageWalletChains =
    qualificationBuild && (canSignNativeTransfer || canSignContractCall);
  const walletConnectAuthorityReady =
    authority.phase === "ready" && (!qualificationBuild || qualifiedVault);
  const qualification = useMemo(
    () => ({
      database,
      qualificationBuild,
      canSignPersonalMessage,
      canSignEip712V3,
      canSignEip712V4,
      canSignNativeTransfer,
      canSignContractCall,
      canExecuteWalletCalls,
      canManageWalletChains,
    }),
    [
      canExecuteWalletCalls,
      canSignContractCall,
      canSignEip712V3,
      canSignEip712V4,
      canSignNativeTransfer,
      canSignPersonalMessage,
      canManageWalletChains,
      database,
      qualificationBuild,
    ],
  );
  const supportedChains =
    authority.phase === "ready"
      ? authority.supportedChains
      : DEFAULT_SUPPORTED_CHAINS;
  const supportedMethods = useMemo(
    () =>
      walletConnectAuthorityReady && authority.account
        ? supportedSessionMethods(
            authority.account,
            canSignPersonalMessage,
            canSignEip712V4,
            canExecuteWalletCalls,
            canSignNativeTransfer || canSignContractCall,
            canManageWalletChains,
          )
        : Object.freeze([]),
    [
      authority,
      canExecuteWalletCalls,
      canManageWalletChains,
      canSignContractCall,
      canSignEip712V4,
      canSignNativeTransfer,
      canSignPersonalMessage,
      walletConnectAuthorityReady,
    ],
  );
  const walletConnect = useWalletConnect(
    walletConnectAuthorityReady ? (authority.account ?? undefined) : undefined,
    walletConnectAuthorityReady,
    supportedChains,
    qualification,
  );
  const contextValue = useMemo(
    () =>
      Object.freeze({
        controller: walletConnect,
        supportedChains,
        supportedMethods,
        vault,
      }),
    [supportedChains, supportedMethods, vault, walletConnect],
  );

  return (
    <WalletConnectContext.Provider value={contextValue}>
      {children}
    </WalletConnectContext.Provider>
  );
}

export function useWalletConnectContext(): WalletConnectContextValue {
  const value = useContext(WalletConnectContext);
  if (!value) {
    throw new Error("WalletConnectProvider is missing");
  }
  return value;
}
