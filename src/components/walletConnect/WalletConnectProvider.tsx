import {
  createContext,
  type PropsWithChildren,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AppState,
  type LayoutChangeEvent,
  StyleSheet,
  View,
} from "react-native";

import { usePublicDatabase } from "../PublicDatabaseProvider";
import WrenVaultModule from "../../../modules/wren-vault";
import {
  readAccountRegistryInTransaction,
  type AccountRegistrySnapshot,
} from "../../adapters/sqlite/accountRegistry";
import {
  readEvmChainRegistryInTransaction,
  readSigningRpcQualifications,
  type SigningRpcQualification,
} from "../../adapters/sqlite/chains";
import { subscribeToAccountRegistry } from "../../application/accountRegistry";
import {
  readWithSigningProfiles,
  subscribeToChainRegistry,
} from "../../application/chainRegistry";
import {
  loadSigningProfiles,
  subscribeToSigningProfiles,
} from "../../adapters/nativeVault/signingProfiles";
import { walletConnectSigningChains } from "../../application/signingReadSession";
import {
  isProtectedNativePresentationActive,
  waitForProtectedNativePresentations,
} from "../../adapters/nativeVault/nativePresentation";
import { useVaultLifecycle } from "../../application/useVaultLifecycle";
import { useWalletConnect } from "../../application/useWalletConnect";
import { WALLET_CONNECT_CHAIN_SELECTION } from "../../application/walletConnectChainSelection";
import type { EvmChainConfig } from "../../domain/chain";
import {
  supportedSessionMethods,
  type SupportedSessionMethod,
} from "../../domain/walletConnect";
import type { VaultStatus } from "../../ports/vault";
import {
  useWalletConnectApprovalEditor,
  WalletConnectApprovalEditor,
} from "./WalletConnectApprovalEditor";
import { WalletConnectFeedback } from "./WalletConnectFeedback";
import { WalletConnectSafetyPresenter } from "./WalletConnectSafetyPresenter";

const DEFAULT_SUPPORTED_CHAINS = Object.freeze(["eip155:1"]);

type WalletConnectAuthority =
  | Readonly<{ phase: "loading" | "error" }>
  | Readonly<{
      phase: "ready";
      revision: number;
      account: AccountRegistrySnapshot["selected"];
      configuredChains: readonly EvmChainConfig[];
      supportedChains: readonly string[];
      signingChains: readonly string[];
    }>;

type WalletConnectController = ReturnType<typeof useWalletConnect>;

type WalletConnectContextValue = Readonly<{
  controller: WalletConnectController;
  configuredChains: readonly EvmChainConfig[];
  onWalletActionShelfLayout: (event: LayoutChangeEvent) => void;
  signingAccountPresent: boolean;
  supportedChains: readonly string[];
  supportedMethods: readonly SupportedSessionMethod[];
  vault: ReturnType<typeof useVaultLifecycle>;
  /** One provider-owned identity snapshot for proposal display and approval. */
  authority: Readonly<{
    readonly revision: number;
    readonly account:
      | Readonly<{
          readonly id: string;
          readonly address: string;
          readonly label: string;
        }>
      | undefined;
  }>;
}>;

const WalletConnectContext = createContext<
  WalletConnectContextValue | undefined
>(undefined);

export function WalletConnectProvider({ children }: PropsWithChildren) {
  const { present: presentApproval, editor: approvalEditor } =
    useWalletConnectApprovalEditor();
  const database = usePublicDatabase();
  const vault = useVaultLifecycle(database);
  const observedVaultStatus =
    vault.phase === "ready" ? vault.status : undefined;
  const vaultStatusFailed = vault.phase === "error";
  const [vaultStatus, setVaultStatus] = useState<VaultStatus>();
  const [authority, setAuthority] = useState<WalletConnectAuthority>({
    phase: "loading",
  });
  const [walletActionShelfHeight, setWalletActionShelfHeight] = useState(0);
  const onWalletActionShelfLayout = useCallback((event: LayoutChangeEvent) => {
    setWalletActionShelfHeight(event.nativeEvent.layout.height);
  }, []);
  const authorityRevision = useRef(0);
  const authoritySuspender = useRef<(origin?: unknown) => void>(
    () => undefined,
  );

  useEffect(() => {
    if (vaultStatusFailed) {
      authoritySuspender.current();
      return;
    }
    if (!observedVaultStatus) return;
    const task = setTimeout(() => setVaultStatus(observedVaultStatus), 0);
    return () => clearTimeout(task);
  }, [observedVaultStatus, vaultStatusFailed]);

  useEffect(() => {
    let mounted = true;
    let foreground = AppState.currentState === "active";
    let generation = 0;

    const load = (withdrawReadyState: boolean, origin?: unknown) => {
      const loadGeneration = ++generation;
      if (withdrawReadyState) authoritySuspender.current(origin);
      if (!foreground) return;

      void readWithSigningProfiles(async () => {
        let snapshot:
          | Readonly<{
              account: AccountRegistrySnapshot["selected"];
              configuredChains: readonly EvmChainConfig[];
              supportedChains: readonly string[];
              qualifications: readonly SigningRpcQualification[];
            }>
          | undefined;
        await database.withExclusiveTransactionAsync(async (transaction) => {
          const accounts = await readAccountRegistryInTransaction(transaction);
          const chains = await readEvmChainRegistryInTransaction(transaction);
          snapshot = Object.freeze({
            account: accounts.selected,
            configuredChains: chains.chains,
            qualifications: WrenVaultModule.nativeSigningEnabled
              ? await readSigningRpcQualifications(transaction)
              : [],
            supportedChains: Object.freeze(
              chains.chains
                .filter((chain) => chain.enabled)
                .map((chain) => chain.id),
            ),
          });
        });
        if (!snapshot) throw new Error("Wallet authority could not be read");
        await loadSigningProfiles();
        const { account, configuredChains, supportedChains, qualifications } =
          snapshot;
        const signingChains =
          WrenVaultModule.nativeSigningEnabled &&
          account &&
          account.type !== "watch"
            ? walletConnectSigningChains(configuredChains, qualifications)
            : [];
        return { account, configuredChains, supportedChains, signingChains };
      })
        .then((snapshot) => {
          if (!mounted || !foreground || loadGeneration !== generation) return;
          authorityRevision.current += 1;
          setAuthority({
            phase: "ready",
            revision: authorityRevision.current,
            ...snapshot,
          });
        })
        .catch(() => {
          if (!mounted || !foreground || loadGeneration !== generation) return;
          setAuthority({ phase: "error" });
        });
    };

    if (foreground) load(false);
    const unsubscribeAccounts = subscribeToAccountRegistry(() => load(true));
    const unsubscribeChains = subscribeToChainRegistry((origin) => {
      // A confirmed selection changes neither the registry's enabled set nor its grants.
      // Keep the originating request live through its own selection.
      load(origin !== WALLET_CONNECT_CHAIN_SELECTION, origin);
    });
    const unsubscribeProfiles = subscribeToSigningProfiles(() => load(true));
    const appStateSubscription = AppState.addEventListener(
      "change",
      (nextState) => {
        if (nextState === "active") {
          foreground = true;
          if (isProtectedNativePresentationActive()) {
            const resumeGeneration = ++generation;
            void waitForProtectedNativePresentations().then((shouldRefresh) => {
              if (
                shouldRefresh &&
                mounted &&
                foreground &&
                resumeGeneration === generation
              ) {
                load(true);
              }
            });
            return;
          }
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
      unsubscribeProfiles();
      appStateSubscription.remove();
    };
  }, [database]);

  const qualificationBuild = WrenVaultModule.qualificationBuild === true;
  const nativeSigningEnabled = WrenVaultModule.nativeSigningEnabled === true;
  const qualifiedVault = nativeSigningEnabled && vaultStatus !== undefined;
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
    nativeSigningEnabled && (canSignNativeTransfer || canSignContractCall);
  const signingChains =
    authority.phase === "ready" ? authority.signingChains : undefined;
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
      signingChains,
      presentApproval,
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
      signingChains,
      presentApproval,
    ],
  );
  // Enabled networks can be shared for read-only sessions. The transport
  // independently projects signing methods onto qualified networks.
  const admissibleChains =
    authority.phase === "ready"
      ? authority.supportedChains
      : DEFAULT_SUPPORTED_CHAINS;
  const authorityTransientlyUnavailable =
    authority.phase === "error" || (nativeSigningEnabled && vaultStatusFailed);
  const walletConnectAuthorityReady =
    authority.phase === "ready" &&
    !authorityTransientlyUnavailable &&
    (!nativeSigningEnabled || qualifiedVault) &&
    admissibleChains.length > 0;
  // The transport requires a non-empty configuration even while authority is
  // withdrawn. accountStateReady remains false, so this fallback advertises
  // nothing until an honest account/chain intersection is available.
  const supportedChains =
    admissibleChains.length > 0 ? admissibleChains : DEFAULT_SUPPORTED_CHAINS;
  const supportedMethods = useMemo(
    () =>
      walletConnectAuthorityReady && authority.account
        ? supportedSessionMethods(
            authority.account,
            canSignPersonalMessage,
            canSignEip712V4,
            canExecuteWalletCalls,
            canSignNativeTransfer &&
              canSignContractCall &&
              authority.signingChains.length > 0,
            canManageWalletChains,
            canSignEip712V3,
          )
        : Object.freeze([]),
    [
      authority,
      canExecuteWalletCalls,
      canManageWalletChains,
      canSignContractCall,
      canSignEip712V3,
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
    authority.phase === "ready" ? authority.revision : 0,
    authorityTransientlyUnavailable,
  );
  useLayoutEffect(() => {
    // Registry callbacks pause transport admission in the same call stack,
    // before React schedules the refreshed public-authority snapshot.
    authoritySuspender.current = walletConnect.suspendAuthorityAdmission;
    return () => {
      authoritySuspender.current = () => undefined;
    };
  }, [walletConnect.suspendAuthorityAdmission]);
  const proposalAuthority = useMemo(() => {
    if (authority.phase !== "ready" || !authority.account) {
      return Object.freeze({ revision: 0, account: undefined });
    }
    return Object.freeze({
      revision: authority.revision,
      account: Object.freeze({
        id: authority.account.id,
        address: authority.account.address,
        label:
          authority.account.type === "watch" ? "Watch account" : "Local wallet",
      }),
    });
  }, [authority]);
  const contextValue = useMemo(
    () =>
      Object.freeze({
        controller: walletConnect,
        configuredChains:
          authority.phase === "ready" ? authority.configuredChains : [],
        onWalletActionShelfLayout,
        signingAccountPresent: Boolean(
          authority.phase === "ready" &&
          authority.account &&
          authority.account.type !== "watch",
        ),
        supportedChains,
        supportedMethods,
        vault,
        authority: proposalAuthority,
      }),
    [
      authority,
      onWalletActionShelfLayout,
      proposalAuthority,
      supportedChains,
      supportedMethods,
      vault,
      walletConnect,
    ],
  );

  return (
    <WalletConnectContext.Provider value={contextValue}>
      <View style={styles.shell}>
        <View style={styles.shell}>{children}</View>
        <WalletConnectFeedback
          accountId={
            walletConnectAuthorityReady ? authority.account?.id : undefined
          }
          configuredChains={contextValue.configuredChains}
          controller={walletConnect}
          walletActionShelfHeight={walletActionShelfHeight}
        />
      </View>
      <WalletConnectSafetyPresenter
        busy={walletConnect.busy}
        onApproveGuardrailWarning={walletConnect.approveGuardrailWarning}
        onApproveSafeReview={walletConnect.approveSafeMethodReview}
        onRejectGuardrailWarning={walletConnect.rejectGuardrailWarning}
        onRejectSafeReview={walletConnect.rejectSafeMethodReview}
        onResolveChainSwitch={walletConnect.resolveChainSwitch}
        state={walletConnect.state}
      />
      {approvalEditor ? (
        <WalletConnectApprovalEditor
          key={approvalEditor.id}
          editor={approvalEditor}
          coveredByReview={Boolean(
            walletConnect.state.safeMethodReview ||
            walletConnect.state.guardrailWarning ||
            walletConnect.state.chainSwitch,
          )}
        />
      ) : null}
    </WalletConnectContext.Provider>
  );
}

const styles = StyleSheet.create({ shell: { flex: 1 } });

export function useWalletConnectContext(): WalletConnectContextValue {
  const value = useContext(WalletConnectContext);
  if (!value) {
    throw new Error("WalletConnectProvider is missing");
  }
  return value;
}
