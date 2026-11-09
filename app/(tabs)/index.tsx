import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Clipboard from "expo-clipboard";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { useSQLiteContext } from "expo-sqlite";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import {
  AccessibilityInfo,
  AppState,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  View,
} from "react-native";

import {
  AccountSelectionSettlementPendingError,
  selectCurrentAccount,
} from "../../src/application/accountRegistry";
import {
  readWalletNetworkScopePreference,
  subscribeToWalletNetworkScopePreference,
  writeWalletNetworkScopePreference,
} from "../../src/adapters/asyncStorage/homeNetworkScopePreference";
import { accountDisplayLabels } from "../../src/application/accountLabels";
import {
  readChainRegistry,
  selectActiveChain,
  subscribeToChainRegistry,
  type ChainRegistrySnapshot,
} from "../../src/application/chainRegistry";
import { useWalletCallRecovery } from "../../src/application/useWalletCallRecovery";
import {
  assetPortfolioTokenDefinition,
  formatAssetAmount,
  type AssetPortfolioSnapshot,
} from "../../src/application/assetPortfolio";
import { useAssetPortfolio } from "../../src/application/useAssetPortfolio";
import { useAssetPortfolioPrices } from "../../src/application/useAssetPortfolioPrices";
import { useEnabledAssetPortfolioPrices } from "../../src/application/useEnabledAssetPortfolioPrices";
import { useEnabledAssetPortfolios } from "../../src/application/useEnabledAssetPortfolios";
import {
  nativeAuthorityCoordinator,
  NativeSecretAccountSettlementPendingError,
  PendingAccountActivationRequiredError,
  refreshNativeSecretAccountAuthority,
  recoverInterruptedSecretAccount,
} from "../../src/application/nativeSecretAccounts";
import { useAccountRegistry } from "../../src/application/useAccountRegistry";
import { useAccountProfiles } from "../../src/application/useAccountProfiles";
import {
  convertUsdMicrosToNativeBaseUnits,
  createAssetPricePresentation,
  formatUsdMicros,
} from "../../src/application/assetPricePresentation";
import type { AssetPortfolioPriceEntry } from "../../src/domain/assetPortfolioPrice";
import type { Account } from "../../src/domain/account";
import type { Eip155ChainId } from "../../src/domain/chain";
import type { BalancePrivacyScope } from "../../src/domain/balancePrivacy";
import { isSendSupportedChain } from "../../src/domain/sendRouteAsset";
import { WrenButton } from "../../src/components/WrenButton";
import { useWrenAccessibilityFocus } from "../../src/components/WrenFocus";
import type { AssetBalanceQuote } from "../../src/components/assets/AssetBalanceRow";
import { WrenEmptyState } from "../../src/components/WrenEmptyState";
import { WrenIcon } from "../../src/components/WrenIcon";
import { WrenListRow } from "../../src/components/WrenListRow";
import { WrenStateView } from "../../src/components/WrenStateView";
import { useSingleAction } from "../../src/components/useSingleAction";
import { useSingleNavigation } from "../../src/components/useSingleNavigation";
import { WrenSheet } from "../../src/components/WrenSheet";
import { WrenScreen } from "../../src/components/WrenScreen";
import { WrenFilmFrame } from "../../src/components/WrenSurface";
import { wrenCopyFeedback } from "../../src/components/WrenHaptics";
import { WrenReviewOverlay } from "../../src/components/WrenReviewOverlay";
import { assetChainColorFor } from "../../src/components/assets/AssetMark";
import {
  NetworkScopeChooser,
  type NetworkScope,
} from "../../src/components/assets/NetworkScopeChooser";
import { useBalancePrivacyPresentation } from "../../src/components/assets/useBalancePrivacyPresentation";
import {
  compareHomeWalletAssets,
  HomeAssetSection,
  type HomeWalletAssetInventoryItem,
} from "../../src/components/home/HomeAssetSection";
import { HomeAccountHeader } from "../../src/components/home/HomeAccountHeader";
import { HomeBalanceSummary } from "../../src/components/home/HomeBalanceSummary";
import {
  HomeAllAssetSection,
  type HomeAllAssetPreviewItem,
} from "../../src/components/home/HomeAllAssetSection";
import { HomeQuickActions } from "../../src/components/home/HomeQuickActions";
import { HomeVaultNotice } from "../../src/components/home/HomeVaultNotice";
import {
  HomeWalletConnectPresenter,
  type HomeWalletConnectLauncherRef,
} from "../../src/components/home/HomeWalletConnectPresenter";
import { useWalletConnectContext } from "../../src/components/walletConnect/WalletConnectProvider";
import {
  presentWalletConnectProposal,
  presentWalletConnectRequester,
} from "../../src/components/walletConnect/sessionPresentation";
import {
  useWrenLargeTextLayout,
  wrenColors,
  wrenFonts,
  wrenRadii,
  wrenSpace,
  wrenTextStyles,
} from "../../src/design/wren";
import { networkPresentationName } from "../../src/design/networkPresentation";
import { compactAddress } from "../../src/design/addressPresentation";

type HomeSheet =
  | "accounts"
  | "connections"
  | "network"
  | "chain-switch"
  | "wallet-call-status"
  | "walletconnect"
  | null;
type HomeSheetLauncher = RefObject<React.ElementRef<typeof Pressable> | null>;
type BalanceDisplayUnit = "fiat" | "native";
type HomeAssetScope = NetworkScope;
type WalletConnectPairingMode = "scanner" | "paste" | "waiting";
type DisconnectReview = Readonly<{
  kind: "all";
  launcher: RefObject<unknown>;
}>;

const emptyAccountsImage =
  require("../../assets/ui/empty-accounts-v2.png") as number;
const EMPTY_PORTFOLIO_TOKENS = Object.freeze(
  [],
) as AssetPortfolioSnapshot["tokens"];
const MAX_WALLET_ASSET_PREVIEW = 6;

const walletCallStatusCopy = (status: number) => {
  switch (status) {
    case 100:
      return {
        title: "Pending",
        message: "Completion is not confirmed yet.",
      };
    case 200:
      return { title: "Confirmed", message: "Every call completed." };
    case 400:
      return {
        title: "Not sent",
        message: "Wren will not retry this request.",
      };
    case 500:
      return {
        title: "Reverted",
        message: "The calls were included but did not complete.",
      };
    case 600:
      return {
        title: "Partially completed",
        message: "Some calls completed and others did not.",
      };
    default:
      return { title: "Status unavailable", message: "Check again later." };
  }
};

export default function HomeScreen() {
  const database = useSQLiteContext();
  useWalletCallRecovery(database);
  const largeText = useWrenLargeTextLayout();
  const routeParams = useLocalSearchParams<{
    sheet?: string | string[];
    origin?: string | string[];
    chainId?: string | string[];
  }>();
  const sheet =
    typeof routeParams.sheet === "string" ? routeParams.sheet : undefined;
  const origin =
    typeof routeParams.origin === "string" ? routeParams.origin : undefined;
  const router = useRouter();
  const navigateOnce = useSingleNavigation();
  const sheetFlight = useSingleAction();
  const systemActionFlight = useSingleAction();
  const [pairingUri, setPairingUri] = useState("");
  const [pairingMode, setPairingMode] =
    useState<WalletConnectPairingMode>("scanner");
  const [routeFocused, setRouteFocused] = useState(false);
  const walletFocusedRef = useRef(false);
  const [selectingAccountId, setSelectingAccountId] = useState<string>();
  const [accountSelectionError, setAccountSelectionError] = useState<string>();
  const [pendingAccountSettlementId, setPendingAccountSettlementId] =
    useState<Account["id"]>();
  const [chainSnapshot, setChainSnapshot] = useState<ChainRegistrySnapshot>();
  const [chainStateReady, setChainStateReady] = useState(false);
  const [chainLoadError, setChainLoadError] = useState(false);
  const [networkSelectionError, setNetworkSelectionError] = useState<string>();
  const [selectingNetwork, setSelectingNetwork] = useState(false);
  const networkSelectionInFlight = useRef(false);
  const networkSelectionNeedsReconcile = useRef(false);
  const chainRefreshGeneration = useRef(0);
  const [recoveryError, setRecoveryError] = useState<string>();
  const [recoveryInProgress, setRecoveryInProgress] = useState(false);
  const [pendingRecoveryActivation, setPendingRecoveryActivation] = useState<
    Readonly<{
      accountId: Account["id"];
      reconcileFirst: boolean;
      selectionCommitted: boolean;
    }>
  >();
  const [copyFeedback, setCopyFeedback] = useState<"address" | undefined>();
  const [balanceDisplayUnit, setBalanceDisplayUnit] =
    useState<BalanceDisplayUnit>("fiat");
  const [walletAssetScope, setWalletAssetScopeState] =
    useState<HomeAssetScope>("all");
  const walletAssetScopeTouched = useRef(false);
  const restoringWalletScope = useRef<HomeAssetScope | undefined>(undefined);
  const [walletRefreshing, setWalletRefreshing] = useState(false);
  const pullRefreshSawLoading = useRef(false);
  const [activeSheet, setActiveSheet] = useState<HomeSheet>(null);
  const [disconnectReview, setDisconnectReview] = useState<DisconnectReview>();
  const [disconnectStatus, setDisconnectStatus] = useState<string>();
  const disconnectReviewOpen = useRef(false);
  const disconnectRestoreTarget = useRef<unknown>(null);
  const disconnectStatusTarget = useRef<React.ElementRef<typeof View>>(null);
  const [currentTimeSeconds, setCurrentTimeSeconds] = useState(() =>
    Math.floor(Date.now() / 1_000),
  );
  const sheetLauncher = useRef<HomeSheetLauncher | null>(null);
  const pendingSheetFocusRestore = useRef<HomeSheetLauncher | null>(null);
  const restoreAccessibilityFocus = useWrenAccessibilityFocus();
  const focusRestoreTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copyFeedbackTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const accountSheetLauncher = useRef<React.ElementRef<typeof Pressable>>(null);
  const requestSheetLauncher = useRef<React.ElementRef<typeof Pressable>>(null);
  const networkSheetLauncher = useRef<React.ElementRef<typeof Pressable>>(null);
  const connectSheetLauncher = useRef<React.ElementRef<typeof Pressable>>(null);
  const accountRegistry = useAccountRegistry(database);
  const accountProfiles = useAccountProfiles(database);
  const accounts =
    accountRegistry.phase === "ready"
      ? accountRegistry.snapshot.accounts
      : Object.freeze([]);
  const accountSheetLabels = useMemo(
    () => accountDisplayLabels(accounts, accountProfiles),
    [accountProfiles, accounts],
  );
  const activeAccount =
    accountRegistry.phase === "ready"
      ? (accountRegistry.snapshot.selected ?? undefined)
      : undefined;

  useEffect(() => {
    let active = true;
    void (async () => {
      let scope = await readWalletNetworkScopePreference(AsyncStorage);
      if (!active || walletAssetScopeTouched.current) return;
      if (scope !== "all") {
        try {
          const registry = await readChainRegistry(database);
          if (!active || walletAssetScopeTouched.current) return;
          const target = registry.chains.find(
            (chain) => chain.id === scope && chain.enabled,
          );
          if (!target) {
            scope = "all";
            void writeWalletNetworkScopePreference(AsyncStorage, scope);
          } else if (registry.selected.id !== target.id) {
            await selectActiveChain(
              database,
              nativeAuthorityCoordinator,
              target.id,
            );
          }
        } catch {
          scope = "all";
        }
      }
      if (active && !walletAssetScopeTouched.current) {
        setWalletAssetScopeState(scope);
      }
    })();
    return () => {
      active = false;
    };
  }, [database]);

  useEffect(
    () =>
      subscribeToWalletNetworkScopePreference((scope) => {
        walletAssetScopeTouched.current = true;
        setWalletAssetScopeState(scope);
      }),
    [],
  );

  const setWalletAssetScope = useCallback((scope: HomeAssetScope) => {
    walletAssetScopeTouched.current = true;
    setWalletAssetScopeState(scope);
    return writeWalletNetworkScopePreference(AsyncStorage, scope);
  }, []);

  useEffect(
    () => () => {
      if (focusRestoreTimer.current) clearTimeout(focusRestoreTimer.current);
      if (copyFeedbackTimer.current) clearTimeout(copyFeedbackTimer.current);
    },
    [],
  );

  const restoreSheetFocus = useCallback(
    (launcher: HomeSheetLauncher | null) => {
      if (launcher === null || !walletFocusedRef.current) return;
      if (AppState.currentState !== "active") {
        pendingSheetFocusRestore.current = launcher;
        return;
      }
      if (focusRestoreTimer.current) clearTimeout(focusRestoreTimer.current);
      focusRestoreTimer.current = setTimeout(() => {
        if (walletFocusedRef.current && AppState.currentState === "active") {
          restoreAccessibilityFocus(launcher.current);
        }
        focusRestoreTimer.current = null;
      }, 350);
    },
    [restoreAccessibilityFocus],
  );

  const openSheet = useCallback(
    (nextSheet: Exclude<HomeSheet, null>, launcher?: HomeSheetLauncher) => {
      sheetFlight.run(() => {
        sheetLauncher.current = launcher ?? null;
        if (nextSheet === "walletconnect") setPairingMode("scanner");
        setActiveSheet(nextSheet);
      });
    },
    [sheetFlight],
  );

  const {
    authority: walletConnectAuthority,
    controller: walletConnect,
    vault,
  } = useWalletConnectContext();
  const cancelWalletConnectPairing = walletConnect.cancelPairing;
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (nextState) => {
      if (nextState !== "active") {
        cancelWalletConnectPairing();
        setPairingUri("");
        setPairingMode("scanner");
        disconnectReviewOpen.current = false;
        setDisconnectReview(undefined);
        systemActionFlight.release();
      } else if (pendingSheetFocusRestore.current !== null) {
        const launcher = pendingSheetFocusRestore.current;
        pendingSheetFocusRestore.current = null;
        restoreSheetFocus(launcher);
      }
    });
    return () => subscription.remove();
  }, [cancelWalletConnectPairing, restoreSheetFocus, systemActionFlight]);
  const walletCallStatus = walletConnect.state.walletCallStatus;
  const chainSwitchRequest = walletConnect.state.chainSwitch;
  useFocusEffect(
    useCallback(() => {
      walletFocusedRef.current = true;
      setRouteFocused(true);
      if (
        !walletCallStatus &&
        (sheet === "network" ||
          sheet === "accounts" ||
          sheet === "connections" ||
          sheet === "walletconnect")
      ) {
        setActiveSheet(sheet);
      }
      return () => {
        walletFocusedRef.current = false;
        if (focusRestoreTimer.current) clearTimeout(focusRestoreTimer.current);
        focusRestoreTimer.current = null;
        pendingSheetFocusRestore.current = null;
        setRouteFocused(false);
        cancelWalletConnectPairing();
        setPairingUri("");
        setPairingMode("scanner");
        disconnectReviewOpen.current = false;
        setDisconnectReview(undefined);
        systemActionFlight.release();
      };
    }, [
      cancelWalletConnectPairing,
      sheet,
      systemActionFlight,
      walletCallStatus,
    ]),
  );
  useEffect(() => {
    if (chainSwitchRequest) {
      const frame = requestAnimationFrame(() => setActiveSheet("chain-switch"));
      return () => cancelAnimationFrame(frame);
    }
    if (activeSheet !== "chain-switch") return undefined;
    const frame = requestAnimationFrame(() => setActiveSheet(null));
    return () => cancelAnimationFrame(frame);
  }, [activeSheet, chainSwitchRequest]);
  useEffect(() => {
    let nextSheet: HomeSheet | undefined;
    if (walletCallStatus && !routeFocused) {
      navigateOnce("/(tabs)");
      return;
    }
    if (walletCallStatus) {
      sheetLauncher.current = accountSheetLauncher;
      nextSheet = "wallet-call-status";
    } else if (!walletCallStatus && activeSheet === "wallet-call-status") {
      const launcher = sheetLauncher.current;
      sheetLauncher.current = null;
      restoreSheetFocus(launcher);
      nextSheet = null;
    }
    if (nextSheet === undefined) return;
    const frame = requestAnimationFrame(() => setActiveSheet(nextSheet));
    return () => cancelAnimationFrame(frame);
  }, [
    activeSheet,
    navigateOnce,
    restoreSheetFocus,
    routeFocused,
    walletCallStatus,
  ]);
  const assetPortfolio = useAssetPortfolio(
    database,
    walletAssetScope !== "all",
  );
  const enabledAssetPortfolios = useEnabledAssetPortfolios(
    database,
    walletAssetScope === "all",
  );
  const enabledPortfolio =
    "portfolio" in enabledAssetPortfolios
      ? enabledAssetPortfolios.portfolio
      : undefined;
  const enabledAssetPortfolioPrices = useEnabledAssetPortfolioPrices(
    enabledPortfolio?.account ? enabledPortfolio.chains : undefined,
    walletAssetScope === "all",
  );

  const refreshChains = useCallback(async () => {
    const generation = ++chainRefreshGeneration.current;
    try {
      const next = await readChainRegistry(database);
      if (generation !== chainRefreshGeneration.current) return;
      setChainSnapshot(next);
      setChainStateReady(true);
      setChainLoadError(false);
      if (
        walletAssetScope !== "all" &&
        !next.chains.some(
          (chain) => chain.id === walletAssetScope && chain.enabled,
        )
      ) {
        setWalletAssetScope("all");
      }
    } catch {
      if (generation !== chainRefreshGeneration.current) return;
      setChainSnapshot(undefined);
      setChainStateReady(false);
      setChainLoadError(true);
    }
  }, [database, setWalletAssetScope, walletAssetScope]);

  useEffect(() => {
    let active = true;
    const reload = async () => {
      if (active) await refreshChains();
    };
    void reload();
    const unsubscribe = subscribeToChainRegistry(() => void reload());
    return () => {
      active = false;
      chainRefreshGeneration.current += 1;
      unsubscribe();
    };
  }, [refreshChains]);

  useEffect(() => {
    if (
      !routeFocused ||
      walletAssetScope === "all" ||
      !chainSnapshot ||
      chainSnapshot.selected.id === walletAssetScope ||
      restoringWalletScope.current === walletAssetScope
    ) {
      return;
    }
    const target = chainSnapshot.chains.find(
      (chain) => chain.id === walletAssetScope && chain.enabled,
    );
    if (!target) return;
    let active = true;
    restoringWalletScope.current = walletAssetScope;
    void selectActiveChain(
      database,
      nativeAuthorityCoordinator,
      walletAssetScope,
    )
      .catch(() => {
        if (active) setChainLoadError(true);
      })
      .finally(() => {
        if (restoringWalletScope.current === walletAssetScope) {
          restoringWalletScope.current = undefined;
        }
      });
    return () => {
      active = false;
    };
  }, [chainSnapshot, database, routeFocused, walletAssetScope]);

  const chooseAccount = async (accountId: (typeof accounts)[number]["id"]) => {
    if (
      selectingAccountId ||
      !activeAccount ||
      (accountId === activeAccount.id &&
        pendingAccountSettlementId !== accountId)
    ) {
      return;
    }
    setSelectingAccountId(accountId);
    setAccountSelectionError(undefined);
    try {
      const selected = await selectCurrentAccount(
        database,
        nativeAuthorityCoordinator,
        walletConnect.withdrawAllSessionsForCurrentAccount,
        walletConnect.restoreCurrentAccount,
        accountId,
      );
      const selectedAccount = selected.selected;
      if (!selectedAccount || selectedAccount.id !== accountId) {
        throw new Error("Selected account did not remain available");
      }
      const selectedLabel =
        accountSheetLabels[selectedAccount.id] ??
        (selectedAccount.type === "watch" ? "Watch account" : "Local wallet");
      setPendingAccountSettlementId(undefined);
      closeSheet();
      AccessibilityInfo.announceForAccessibility(`${selectedLabel} selected`);
    } catch (cause) {
      if (cause instanceof AccountSelectionSettlementPendingError) {
        setPendingAccountSettlementId(cause.accountId);
        setAccountSelectionError(
          "The account changed, but secure access still needs to finish.",
        );
      } else if (cause instanceof PendingAccountActivationRequiredError) {
        setPendingAccountSettlementId(cause.accountId);
        setAccountSelectionError(
          "Finish selecting the saved account before using another account.",
        );
      } else {
        setAccountSelectionError(
          pendingAccountSettlementId === accountId
            ? "Secure access still could not finish. Try again."
            : "This account could not be selected. Try again.",
        );
      }
    } finally {
      setSelectingAccountId(undefined);
    }
  };

  const pair = async () => {
    try {
      await walletConnect.pair(pairingUri);
      setPairingMode("waiting");
    } catch {
      // The hook exposes a generic error without retaining the pairing URI.
    } finally {
      setPairingUri("");
    }
  };

  const pairScannedUri = useCallback(
    async (uri: string) => {
      await walletConnect.pair(uri);
    },
    [walletConnect],
  );

  const pairingModeFromLifecycle =
    activeSheet === "walletconnect" &&
    (walletConnect.state.pairing.milestone === "pairing" ||
      walletConnect.state.pairing.milestone === "awaiting-proposal")
      ? "waiting"
      : pairingMode;

  const approveProposal = async (
    proposalId: number,
    expected: Readonly<{
      readonly accountId: string;
      readonly revision: number;
    }>,
  ) => {
    try {
      await walletConnect.approveProposal(proposalId, expected);
    } catch {
      // The hook owns the user-safe failure state.
    }
  };

  const rejectProposal = async () => {
    try {
      await walletConnect.rejectProposal();
    } catch {
      // The hook owns the user-safe failure state.
    }
  };

  const disconnectAllSessions = async (): Promise<boolean> => {
    try {
      await walletConnect.disconnectAllSessions();
      return true;
    } catch {
      // The hook owns the user-safe failure state.
      return false;
    }
  };

  const disconnectSession = async (id: string): Promise<boolean> => {
    try {
      await walletConnect.disconnectSession(id);
      return true;
    } catch {
      // The hook owns the user-safe failure state.
      return false;
    }
  };

  const confirmDisconnectAllSessions = (
    launcher: HomeWalletConnectLauncherRef,
  ) => {
    if (
      walletConnect.busy ||
      walletConnect.state.sessions === 0 ||
      disconnectReviewOpen.current
    )
      return;
    systemActionFlight.run(() => {
      disconnectReviewOpen.current = true;
      setDisconnectStatus(undefined);
      disconnectRestoreTarget.current = launcher.current;
      setDisconnectReview({ kind: "all", launcher });
      systemActionFlight.release();
    });
  };

  const confirmDisconnectSession = (
    id: string,
    name: string,
    origin: string,
    launcher: HomeWalletConnectLauncherRef,
  ) => {
    if (walletConnect.busy || disconnectReviewOpen.current) return;
    const requester = presentWalletConnectRequester({
      label: name,
      url: origin,
    });
    systemActionFlight.run(async () => {
      setDisconnectStatus(undefined);
      disconnectRestoreTarget.current = launcher.current;
      const disconnected = await disconnectSession(id);
      if (!disconnected) return;
      const status = `${requester.label} disconnected.`;
      setDisconnectStatus(status);
      disconnectRestoreTarget.current = disconnectStatusTarget.current;
      AccessibilityInfo.announceForAccessibility(status);
    });
  };

  const cancelDisconnectReview = () => {
    if (walletConnect.busy) return;
    disconnectReviewOpen.current = false;
    setDisconnectReview(undefined);
    systemActionFlight.release();
  };

  const confirmDisconnectReview = async () => {
    const review = disconnectReview;
    if (!review || walletConnect.busy) return;
    const disconnected = await disconnectAllSessions();
    if (disconnected) {
      const status = "All apps disconnected.";
      setDisconnectStatus(status);
      disconnectRestoreTarget.current = disconnectStatusTarget.current;
      AccessibilityInfo.announceForAccessibility(status);
    }
    disconnectReviewOpen.current = false;
    setDisconnectReview(undefined);
    systemActionFlight.release();
  };

  const proposal = walletConnect.state.proposals[0];
  const proposalPresentation = proposal
    ? presentWalletConnectProposal(proposal)
    : undefined;
  const lastAnnouncedProposalId = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!proposal) {
      lastAnnouncedProposalId.current = undefined;
      return;
    }
    if (lastAnnouncedProposalId.current === proposal.id) return;
    lastAnnouncedProposalId.current = proposal.id;
    if (activeSheet === "walletconnect") return;
    AccessibilityInfo.announceForAccessibility(
      `Connection request from ${proposalPresentation?.label ?? "Unknown app"}`,
    );
  }, [activeSheet, proposal, proposalPresentation?.label]);
  useEffect(() => {
    if (!proposal) return;
    const update = () => setCurrentTimeSeconds(Math.floor(Date.now() / 1_000));
    update();
    const delay = Math.max(0, proposal.expiresAt * 1_000 - Date.now());
    const timer = setTimeout(update, delay + 25);
    return () => clearTimeout(timer);
  }, [proposal]);
  useEffect(() => {
    if (!proposal || activeSheet !== "walletconnect") return;
    const transition = requestAnimationFrame(() => {
      setActiveSheet("connections");
      if (sheet) router.setParams({ sheet: "connections" });
    });
    return () => cancelAnimationFrame(transition);
  }, [activeSheet, proposal, router, sheet]);
  const walletConnectSigningAccountPresent =
    activeAccount !== undefined && activeAccount.type !== "watch";
  const canPair =
    !walletConnect.busy &&
    walletConnect.state.status === "ready" &&
    walletConnectSigningAccountPresent &&
    pairingUri.trim().length > 0;
  const canSend =
    activeAccount?.type !== "watch" &&
    Boolean(activeAccount) &&
    Boolean(
      chainSnapshot?.chains.some(
        (chain) => chain.enabled && isSendSupportedChain(chain.id),
      ),
    ) &&
    vault.phase === "ready" &&
    vault.status.canSignNativeTransfer === true;
  const recoverableVaultIds =
    vault.phase === "ready" ? vault.recoverableVaultIds : [];
  const selectedEnabledPortfolio =
    enabledPortfolio?.account?.id === activeAccount?.id
      ? enabledPortfolio?.chains.find(
          (item) => item.chain.id === chainSnapshot?.selected.id,
        )
      : undefined;
  const visiblePortfolio: AssetPortfolioSnapshot | undefined =
    walletAssetScope === "all"
      ? selectedEnabledPortfolio && enabledPortfolio
        ? {
            ...selectedEnabledPortfolio,
            account: enabledPortfolio.account,
            refreshedAtMs: enabledPortfolio.refreshedAtMs,
          }
        : undefined
      : assetPortfolio.phase === "ready" &&
          activeAccount &&
          assetPortfolio.portfolio.account?.id === activeAccount.id &&
          chainSnapshot?.selected.id === assetPortfolio.portfolio.chain.id
        ? assetPortfolio.portfolio
        : undefined;
  const nativeBalanceSnapshot =
    visiblePortfolio?.nativeBalance.phase === "ready"
      ? visiblePortfolio.nativeBalance.snapshot.balance
      : undefined;
  const visibleTokens = visiblePortfolio?.tokens ?? EMPTY_PORTFOLIO_TOKENS;
  const enabledTokens = useMemo(
    () =>
      enabledPortfolio?.chains.flatMap((chainPortfolio) =>
        chainPortfolio.tokens.map((token) => ({
          chainId: chainPortfolio.chain.id,
          token,
        })),
      ) ?? [],
    [enabledPortfolio],
  );
  const privacyScopes = useMemo<readonly BalancePrivacyScope[]>(
    () =>
      activeAccount
        ? (walletAssetScope === "all"
            ? enabledTokens.map(({ token }) => token)
            : visibleTokens
          ).map((token) => {
            const definition = assetPortfolioTokenDefinition(token);
            return Object.freeze({
              accountId: activeAccount.id,
              chainId: definition.chainId,
              assetId: definition.assetId as BalancePrivacyScope["assetId"],
            });
          })
        : [],
    [activeAccount, enabledTokens, visibleTokens, walletAssetScope],
  );
  const privacy = useBalancePrivacyPresentation(database, privacyScopes);
  const balancesVisible = !privacy.accountValuesHidden;
  const assetPortfolioPrices = useAssetPortfolioPrices(
    database,
    visiblePortfolio,
    walletAssetScope !== "all",
  );
  const onWalletRefresh = useCallback(() => {
    pullRefreshSawLoading.current = false;
    setWalletRefreshing(true);
    if (walletAssetScope === "all") enabledAssetPortfolios.refresh();
    else assetPortfolio.refresh();
  }, [assetPortfolio, enabledAssetPortfolios, walletAssetScope]);
  const assetPortfolioRefreshing =
    assetPortfolio.phase === "ready" && assetPortfolio.refreshing;
  const activePortfolioLoading =
    walletAssetScope === "all"
      ? enabledAssetPortfolios.phase === "loading"
      : assetPortfolio.phase === "loading" || assetPortfolioRefreshing;
  const activePriceLoading =
    walletAssetScope === "all"
      ? enabledAssetPortfolioPrices.phase === "loading"
      : assetPortfolioPrices.phase === "loading";
  useEffect(() => {
    if (!walletRefreshing) return;
    const loading = activePortfolioLoading || activePriceLoading;
    if (loading) {
      pullRefreshSawLoading.current = true;
    } else if (pullRefreshSawLoading.current) {
      pullRefreshSawLoading.current = false;
      setWalletRefreshing(false);
    }
  }, [activePortfolioLoading, activePriceLoading, walletRefreshing]);
  const activePortfolioPhase =
    walletAssetScope === "all"
      ? enabledAssetPortfolios.phase
      : assetPortfolio.phase;
  const nativeBalancePhase = !activeAccount
    ? "idle"
    : activePortfolioPhase === "error" && !visiblePortfolio
      ? "error"
      : activePortfolioPhase === "loading" || !visiblePortfolio
        ? "loading"
        : nativeBalanceSnapshot
          ? "ready"
          : "error";
  const nativeBalanceText = nativeBalanceSnapshot
    ? formatAssetAmount(
        nativeBalanceSnapshot.baseUnits,
        nativeBalanceSnapshot.currencyDecimals,
        nativeBalanceSnapshot.currencySymbol,
        4,
      )
    : nativeBalancePhase === "loading"
      ? "Loading balance…"
      : nativeBalancePhase === "error"
        ? "—"
        : "—";
  const priceEntries = useMemo(() => {
    const chains =
      walletAssetScope === "all"
        ? enabledAssetPortfolioPrices.phase === "ready" ||
          enabledAssetPortfolioPrices.phase === "loading"
          ? enabledAssetPortfolioPrices.chains
          : undefined
        : assetPortfolioPrices.phase === "ready" ||
            assetPortfolioPrices.phase === "loading"
          ? assetPortfolioPrices.snapshot?.chains
          : undefined;
    if (!chains) return undefined;
    const entries = new Map<string, AssetPortfolioPriceEntry>();
    for (const chain of chains) {
      if (
        walletAssetScope === "all" &&
        chain.chainId !== chainSnapshot?.selected.id
      )
        continue;
      if (chain.nativeEntry) {
        entries.set(chain.nativeEntry.assetId, chain.nativeEntry);
      }
      for (const asset of chain.assets) {
        if (asset.phase === "observed") {
          entries.set(asset.assetId, asset.entry);
        }
      }
    }
    return [...entries.values()];
  }, [
    assetPortfolioPrices,
    enabledAssetPortfolioPrices,
    walletAssetScope,
    chainSnapshot,
  ]);
  const enabledPriceEntriesByChain = useMemo(() => {
    const entriesByChain = new Map<
      string,
      ReadonlyMap<string, AssetPortfolioPriceEntry>
    >();
    const chains =
      enabledAssetPortfolioPrices.phase === "ready" ||
      enabledAssetPortfolioPrices.phase === "loading"
        ? enabledAssetPortfolioPrices.chains
        : undefined;
    if (!chains) return entriesByChain;
    for (const chain of chains) {
      entriesByChain.set(
        chain.chainId,
        new Map([
          ...(chain.nativeEntry
            ? ([[chain.nativeEntry.assetId, chain.nativeEntry]] as const)
            : []),
          ...chain.assets.flatMap((asset) =>
            asset.phase === "observed"
              ? ([[asset.assetId, asset.entry]] as const)
              : [],
          ),
        ]),
      );
    }
    return entriesByChain;
  }, [enabledAssetPortfolioPrices]);
  const requestedPriceAssetIds = useMemo(
    () =>
      new Set(
        assetPortfolioPrices.phase === "loading"
          ? assetPortfolioPrices.requestedAssetIds
          : [],
      ),
    [assetPortfolioPrices],
  );
  const nativePriceEntry = priceEntries?.find(
    (entry) => entry.kind === "native",
  );
  const nativePricePresentation = useMemo(() => {
    if (!nativeBalanceSnapshot || nativePriceEntry?.phase !== "priced") {
      return undefined;
    }
    return createAssetPricePresentation({
      balanceBaseUnits: nativeBalanceSnapshot.baseUnits,
      decimals: nativeBalanceSnapshot.currencyDecimals,
      currentPriceUsdMicros: nativePriceEntry.currentUsdMicrodollars,
      previousPriceUsdMicros: nativePriceEntry.previousUsdMicrodollars,
    });
  }, [nativeBalanceSnapshot, nativePriceEntry]);
  const tokenPricePresentations = useMemo(() => {
    const presentations = new Map<
      string,
      ReturnType<typeof createAssetPricePresentation>
    >();
    if (!priceEntries) return presentations;
    const entries = new Map(
      priceEntries.map((entry) => [entry.assetId, entry]),
    );
    for (const token of visibleTokens) {
      const { balance } = token;
      const definition = assetPortfolioTokenDefinition(token);
      const price = entries.get(definition.assetId);
      if (balance.phase !== "ready" || price?.phase !== "priced") continue;
      presentations.set(
        definition.assetId,
        createAssetPricePresentation({
          balanceBaseUnits: balance.snapshot.baseUnits,
          decimals: definition.decimals,
          currentPriceUsdMicros: price.currentUsdMicrodollars,
          previousPriceUsdMicros: price.previousUsdMicrodollars,
        }),
      );
    }
    return presentations;
  }, [priceEntries, visibleTokens]);
  const enabledRequestedPriceAssetIds = useMemo(
    () =>
      new Set(
        enabledAssetPortfolioPrices.phase === "loading"
          ? enabledAssetPortfolioPrices.requestedAssetIds
          : [],
      ),
    [enabledAssetPortfolioPrices],
  );
  const walletAssetInventory = useMemo<
    readonly HomeWalletAssetInventoryItem[]
  >(() => {
    const chain = chainSnapshot?.selected;
    if (!activeAccount || !chain) return [];
    const nativeItem: HomeWalletAssetInventoryItem = {
      assetId: `${chain.id}/native`,
      balanceBaseUnits: nativeBalanceSnapshot?.baseUnits,
      decimals: chain.nativeCurrency.decimals,
      kind: "native",
      totalUsdMicros: nativePricePresentation?.totalUsdMicros,
    };
    const tokenItems: HomeWalletAssetInventoryItem[] = visibleTokens
      .filter((token) => {
        const definition = assetPortfolioTokenDefinition(token);
        return !privacy.hiddenAssetIds.has(definition.assetId);
      })
      .map((token) => {
        const definition = assetPortfolioTokenDefinition(token);
        return {
          assetId: definition.assetId,
          balanceBaseUnits:
            token.balance.phase === "ready"
              ? token.balance.snapshot.baseUnits
              : undefined,
          decimals: definition.decimals,
          kind: "token",
          token,
          totalUsdMicros: tokenPricePresentations.get(definition.assetId)
            ?.totalUsdMicros,
        };
      });
    return [nativeItem, ...tokenItems].sort(compareHomeWalletAssets);
  }, [
    activeAccount,
    chainSnapshot?.selected,
    nativeBalanceSnapshot,
    nativePricePresentation,
    tokenPricePresentations,
    visibleTokens,
    privacy.hiddenAssetIds,
  ]);
  const walletAssetPreview = walletAssetInventory.slice(
    0,
    MAX_WALLET_ASSET_PREVIEW,
  );
  const portfolioValuation = useMemo(() => {
    if (!nativeBalanceSnapshot) {
      return Object.freeze({ totalUsdMicros: undefined, hasUnpriced: false });
    }
    let total = 0n;
    let pricedPositionCount = 0;
    let hasUnpriced = false;
    if (nativeBalanceSnapshot.baseUnits > 0n) {
      if (!nativePricePresentation || nativePriceEntry?.phase !== "priced") {
        hasUnpriced = true;
      } else {
        total = nativePricePresentation.totalUsdMicros;
        pricedPositionCount += 1;
      }
    }
    for (const token of visibleTokens) {
      const { balance } = token;
      if (
        privacy.hiddenAssetIds.has(assetPortfolioTokenDefinition(token).assetId)
      ) {
        continue;
      }
      if (balance.phase !== "ready") {
        hasUnpriced = true;
        continue;
      }
      if (balance.snapshot.baseUnits === 0n) continue;
      const presentation = tokenPricePresentations.get(
        assetPortfolioTokenDefinition(token).assetId,
      );
      if (!presentation) {
        hasUnpriced = true;
        continue;
      }
      total += presentation.totalUsdMicros;
      pricedPositionCount += 1;
    }
    return Object.freeze({
      totalUsdMicros:
        hasUnpriced && pricedPositionCount === 0 ? undefined : total,
      hasUnpriced,
    });
  }, [
    nativePriceEntry,
    nativeBalanceSnapshot,
    nativePricePresentation,
    tokenPricePresentations,
    visibleTokens,
    privacy.hiddenAssetIds,
  ]);
  const allPortfolioPresentation = useMemo(() => {
    if (!enabledPortfolio?.account) {
      return Object.freeze({
        count: 0,
        hasUnavailable: false,
        hasUnpriced: false,
        items: [] as readonly HomeAllAssetPreviewItem[],
        totalUsdMicros: undefined as bigint | undefined,
      });
    }
    let totalUsdMicros = 0n;
    let hasUnavailable = false;
    let hasUnpriced = false;
    const items: (HomeAllAssetPreviewItem &
      Readonly<{
        balanceBaseUnits: bigint | undefined;
        decimals: number;
        totalUsdMicros: bigint | undefined;
      }>)[] = [];
    for (const chainPortfolio of enabledPortfolio.chains) {
      const chain = chainPortfolio.chain;
      const network = networkPresentationName(chain.id, chain.name);
      const entries = enabledPriceEntriesByChain.get(chain.id);
      const nativeBalance =
        chainPortfolio.nativeBalance.phase === "ready"
          ? chainPortfolio.nativeBalance.snapshot.balance
          : undefined;
      const nativeEntry = entries?.get(`${chain.id}/native`);
      const nativePrice =
        nativeBalance && nativeEntry?.phase === "priced"
          ? createAssetPricePresentation({
              balanceBaseUnits: nativeBalance.baseUnits,
              currentPriceUsdMicros: nativeEntry.currentUsdMicrodollars,
              decimals: nativeBalance.currencyDecimals,
              previousPriceUsdMicros: nativeEntry.previousUsdMicrodollars,
            })
          : undefined;
      if (!nativeBalance) hasUnavailable = true;
      else if (nativeBalance.baseUnits > 0n) {
        if (nativePrice) {
          totalUsdMicros += nativePrice.totalUsdMicros;
        } else hasUnpriced = true;
      }
      items.push({
        amount: nativeBalance
          ? formatAssetAmount(
              nativeBalance.baseUnits,
              nativeBalance.currencyDecimals,
              nativeBalance.currencySymbol,
              4,
            )
          : "Unavailable",
        assetId: `${chain.id}/native`,
        balanceBaseUnits: nativeBalance?.baseUnits,
        chainId: chain.id,
        decimals: chain.nativeCurrency.decimals,
        name: chain.nativeCurrency.name,
        native: true,
        network,
        quote: homeAllAssetQuote(
          nativePrice,
          enabledRequestedPriceAssetIds.has(`${chain.id}/native`),
        ),
        symbol: chain.nativeCurrency.symbol,
        totalUsdMicros: nativePrice?.totalUsdMicros,
        unverified: false,
      });
      for (const token of chainPortfolio.tokens) {
        const definition = assetPortfolioTokenDefinition(token);
        if (privacy.hiddenAssetIds.has(definition.assetId)) continue;
        const balance =
          token.balance.phase === "ready" ? token.balance.snapshot : undefined;
        const entry = entries?.get(definition.assetId);
        const price =
          balance && entry?.phase === "priced"
            ? createAssetPricePresentation({
                balanceBaseUnits: balance.baseUnits,
                currentPriceUsdMicros: entry.currentUsdMicrodollars,
                decimals: definition.decimals,
                previousPriceUsdMicros: entry.previousUsdMicrodollars,
              })
            : undefined;
        if (!balance) hasUnavailable = true;
        else if (balance.baseUnits > 0n) {
          if (price) {
            totalUsdMicros += price.totalUsdMicros;
          } else hasUnpriced = true;
        }
        items.push({
          amount: balance
            ? formatAssetAmount(
                balance.baseUnits,
                definition.decimals,
                definition.symbol,
                4,
              )
            : "Unavailable",
          assetId: definition.assetId,
          balanceBaseUnits: balance?.baseUnits,
          chainId: definition.chainId,
          contractAddress: definition.contractAddress,
          decimals: definition.decimals,
          name: definition.name,
          native: false,
          network,
          quote: homeAllAssetQuote(
            price,
            enabledRequestedPriceAssetIds.has(definition.assetId),
          ),
          symbol: definition.symbol,
          totalUsdMicros: price?.totalUsdMicros,
          unverified: token.record !== undefined,
        });
      }
    }
    items.sort((left, right) => {
      const leftUsd = left.totalUsdMicros ?? 0n;
      const rightUsd = right.totalUsdMicros ?? 0n;
      if (leftUsd > rightUsd) return -1;
      if (leftUsd < rightUsd) return 1;
      const difference = left.decimals - right.decimals;
      const leftBalance =
        difference < 0
          ? (left.balanceBaseUnits ?? 0n) * 10n ** BigInt(-difference)
          : (left.balanceBaseUnits ?? 0n);
      const rightBalance =
        difference > 0
          ? (right.balanceBaseUnits ?? 0n) * 10n ** BigInt(difference)
          : (right.balanceBaseUnits ?? 0n);
      return (
        (leftBalance > rightBalance
          ? -1
          : leftBalance < rightBalance
            ? 1
            : 0) || left.assetId.localeCompare(right.assetId)
      );
    });
    return Object.freeze({
      count: items.length,
      hasUnavailable,
      hasUnpriced,
      items: items.slice(0, MAX_WALLET_ASSET_PREVIEW),
      totalUsdMicros:
        hasUnavailable || hasUnpriced ? undefined : totalUsdMicros,
    });
  }, [
    enabledPortfolio,
    enabledPriceEntriesByChain,
    enabledRequestedPriceAssetIds,
    privacy.hiddenAssetIds,
  ]);
  const portfolioTotalUsdMicros = portfolioValuation.totalUsdMicros;
  const nativeCurrencySymbol =
    chainSnapshot?.selected.nativeCurrency.symbol ?? "native";
  const nativeTotalText =
    portfolioTotalUsdMicros === 0n
      ? `${nativeCurrencySymbol} 0`
      : portfolioTotalUsdMicros !== undefined &&
          nativePriceEntry?.phase === "priced"
        ? `${nativeCurrencySymbol} ${formatAssetAmount(
            convertUsdMicrosToNativeBaseUnits({
              totalUsdMicros: portfolioTotalUsdMicros,
              nativePriceUsdMicros: nativePriceEntry.currentUsdMicrodollars,
              nativeDecimals: nativeBalanceSnapshot?.currencyDecimals ?? 18,
            }),
            nativeBalanceSnapshot?.currencyDecimals ?? 18,
            "",
            4,
          ).trim()}`
        : assetPortfolioPrices.phase === "loading"
          ? `${nativeCurrencySymbol} …`
          : `${nativeCurrencySymbol} —`;
  const fiatTotalText =
    portfolioTotalUsdMicros === undefined
      ? assetPortfolioPrices.phase === "loading"
        ? "$ …"
        : "$ —"
      : formatUsdMicros(portfolioTotalUsdMicros);
  const totalBalanceText =
    balanceDisplayUnit === "fiat" ? fiatTotalText : nativeTotalText;
  const allFiatTotalText =
    allPortfolioPresentation.totalUsdMicros === undefined
      ? enabledAssetPortfolioPrices.phase === "loading"
        ? "$ …"
        : "$ —"
      : formatUsdMicros(allPortfolioPresentation.totalUsdMicros);
  const allNativeTotalText =
    allPortfolioPresentation.totalUsdMicros === 0n
      ? `≈ ${nativeCurrencySymbol} 0`
      : allPortfolioPresentation.totalUsdMicros !== undefined &&
          nativePriceEntry?.phase === "priced"
        ? `≈ ${nativeCurrencySymbol} ${formatAssetAmount(
            convertUsdMicrosToNativeBaseUnits({
              totalUsdMicros: allPortfolioPresentation.totalUsdMicros,
              nativePriceUsdMicros: nativePriceEntry.currentUsdMicrodollars,
              nativeDecimals: nativeBalanceSnapshot?.currencyDecimals ?? 18,
            }),
            nativeBalanceSnapshot?.currencyDecimals ?? 18,
            "",
            4,
          ).trim()}`
        : enabledAssetPortfolioPrices.phase === "loading"
          ? `${nativeCurrencySymbol} …`
          : `${nativeCurrencySymbol} —`;
  const displayedTotalBalanceText =
    walletAssetScope === "all"
      ? balanceDisplayUnit === "fiat"
        ? allFiatTotalText
        : allNativeTotalText
      : totalBalanceText;
  const allNetworkNativeEquivalentUnavailable =
    allPortfolioPresentation.totalUsdMicros !== 0n &&
    nativePriceEntry?.phase !== "priced";
  const displayAccount = activeAccount;
  const accountRegistryReady = accountRegistry.phase === "ready";
  const accountRegistryFailed = accountRegistry.phase === "error";
  const selectedChainColor = assetChainColorFor(
    walletAssetScope === "all" ? "" : (chainSnapshot?.selected.id ?? ""),
  );
  const displayAccountName = activeAccount
    ? (accountSheetLabels[activeAccount.id] ??
      (activeAccount.type === "watch" ? "Watch account" : "Local wallet"))
    : "No account";
  const selectedNetworkName =
    walletAssetScope === "all"
      ? "All networks"
      : chainSnapshot
        ? networkPresentationName(
            chainSnapshot.selected.id,
            chainSnapshot.selected.name,
          )
        : "Network";
  let walletCallStatusMessage: string | undefined;
  if (walletCallStatus) {
    let decimalChainId: string | undefined;
    try {
      decimalChainId = BigInt(walletCallStatus.chainId).toString(10);
    } catch {
      decimalChainId = undefined;
    }
    const caipChainId = decimalChainId
      ? (`eip155:${decimalChainId}` as Eip155ChainId)
      : undefined;
    const configuredChain = chainSnapshot?.chains.find(
      (chain) => chain.id === caipChainId,
    );
    const networkName = configuredChain
      ? networkPresentationName(configuredChain.id, configuredChain.name)
      : decimalChainId
        ? `network ${decimalChainId}`
        : "an unavailable network";
    const receiptCount = walletCallStatus.receipts?.length ?? 0;
    const receiptCopy =
      (walletCallStatus.status === 200 || walletCallStatus.status === 600) &&
      receiptCount > 0
        ? ` ${receiptCount} ${receiptCount === 1 ? "transaction" : "transactions"} recorded on-chain.`
        : walletCallStatus.status === 500 && receiptCount > 0
          ? receiptCount === 1
            ? " A transaction record is available for the reverted call."
            : ` ${receiptCount} transaction records are available for reverted calls.`
          : "";
    walletCallStatusMessage = `${walletCallStatusCopy(walletCallStatus.status).message} On ${networkName}.${receiptCopy}`;
  }
  const addressCopied = copyFeedback === "address";
  const setCopiedFeedback = () => {
    setCopyFeedback("address");
    if (copyFeedbackTimer.current) clearTimeout(copyFeedbackTimer.current);
    copyFeedbackTimer.current = setTimeout(() => {
      setCopyFeedback(undefined);
      copyFeedbackTimer.current = null;
    }, 1_800);
  };
  const copyDisplayAddress = async () => {
    if (!displayAccount) return;
    try {
      if (!(await Clipboard.setStringAsync(displayAccount.address)))
        throw new Error("clipboard-write-failed");
      wrenCopyFeedback();
      setCopiedFeedback();
      AccessibilityInfo.announceForAccessibility("Address copied");
    } catch {
      AccessibilityInfo.announceForAccessibility("Address could not be copied");
    }
  };
  const recoverNextWallet = async () => {
    const vaultId = recoverableVaultIds[0];
    if ((!vaultId && !pendingRecoveryActivation) || recoveryInProgress) return;

    setRecoveryError(undefined);
    setRecoveryInProgress(true);
    let activation = pendingRecoveryActivation;
    try {
      if (!activation) {
        if (!vaultId) return;
        try {
          const result = await recoverInterruptedSecretAccount(
            database,
            vaultId,
          );
          if (result.outcome !== "admitted") return;
          activation = {
            accountId: result.account.id,
            reconcileFirst: false,
            selectionCommitted: false,
          };
        } catch (cause) {
          if (cause instanceof NativeSecretAccountSettlementPendingError) {
            activation = {
              accountId: cause.account.id,
              reconcileFirst: true,
              selectionCommitted: false,
            };
          } else if (cause instanceof PendingAccountActivationRequiredError) {
            activation = {
              accountId: cause.accountId,
              reconcileFirst: false,
              selectionCommitted: false,
            };
          } else {
            throw cause;
          }
        }
      }
      setPendingRecoveryActivation(activation);
      if (activation.reconcileFirst) {
        await refreshNativeSecretAccountAuthority(database);
      }
      await nativeAuthorityCoordinator.waitForLifecycleLock();
      if (AppState.currentState !== "active") {
        throw new Error("Recovered account activation needs the foreground");
      }
      const selected = await selectCurrentAccount(
        database,
        nativeAuthorityCoordinator,
        walletConnect.withdrawAllSessionsForCurrentAccount,
        walletConnect.restoreCurrentAccount,
        activation.accountId,
      );
      if (selected.selected?.id !== activation.accountId) {
        throw new Error("Recovered account did not remain selected");
      }
      setPendingRecoveryActivation(undefined);
      vault.refresh();
    } catch (cause) {
      if (cause instanceof AccountSelectionSettlementPendingError) {
        setPendingRecoveryActivation({
          accountId: cause.accountId,
          reconcileFirst: false,
          selectionCommitted: true,
        });
        setRecoveryError("Account selected. Finish secure access to continue.");
      } else if (activation) {
        setPendingRecoveryActivation(activation);
        setRecoveryError(
          activation.selectionCommitted
            ? "Account selected. Secure access still could not finish. Try again."
            : activation.reconcileFirst
              ? "The account was saved, but secure setup did not finish. Try again."
              : "The account was saved, but it could not be selected. Try again.",
        );
      } else {
        setRecoveryError("Could not finish setup. Try again.");
      }
    } finally {
      setRecoveryInProgress(false);
    }
  };

  const closeSheet = () => {
    if (networkSelectionInFlight.current && activeSheet === "network") return;
    if (walletConnect.busy && activeSheet === "connections") return;
    if (activeSheet === "wallet-call-status") {
      walletConnect.dismissWalletCallStatus();
    }
    if (activeSheet === "chain-switch") {
      walletConnect.resolveChainSwitch(false);
    }
    sheetFlight.release();
    if (activeSheet === "walletconnect") cancelWalletConnectPairing();
    setPairingUri("");
    setPairingMode("scanner");
    setDisconnectStatus(undefined);
    setActiveSheet(null);
    if (sheet === "network" && origin === "send") {
      router.setParams({ chainId: "", origin: "", sheet: "" });
      if (router.canGoBack()) router.back();
      else router.replace("/send");
      return;
    }
    if (sheet === "accounts" && (origin === "assets" || origin === "earn")) {
      if (router.canGoBack()) router.back();
      else router.replace(origin === "assets" ? "/assets" : "/earn");
      return;
    }
    if (sheet) router.setParams({ chainId: "", origin: "", sheet: "" });
    const launcher = sheetLauncher.current;
    sheetLauncher.current = null;
    restoreSheetFocus(launcher);
  };

  const chooseNetworkScope = async (scope: HomeAssetScope) => {
    if (networkSelectionInFlight.current || !walletFocusedRef.current) return;
    networkSelectionInFlight.current = true;
    setSelectingNetwork(true);
    setNetworkSelectionError(undefined);
    try {
      if (
        scope !== "all" &&
        (chainSnapshot?.selected.id !== scope ||
          networkSelectionNeedsReconcile.current)
      ) {
        networkSelectionNeedsReconcile.current = true;
        await selectActiveChain(database, nativeAuthorityCoordinator, scope);
        networkSelectionNeedsReconcile.current = false;
      }
      const saved = await setWalletAssetScope(scope);
      if (!saved) {
        setNetworkSelectionError(
          "This network view is active for this session, but could not be saved. Choose it again to retry.",
        );
        return;
      }
      networkSelectionInFlight.current = false;
      if (walletFocusedRef.current && AppState.currentState === "active") {
        closeSheet();
      }
    } catch {
      setNetworkSelectionError(
        "The network could not be selected. Choose it again to retry.",
      );
    } finally {
      networkSelectionInFlight.current = false;
      setSelectingNetwork(false);
    }
  };

  const resolveChainSwitch = (approved: boolean) => {
    walletConnect.resolveChainSwitch(approved);
    setActiveSheet(null);
  };

  return (
    <>
      <WrenScreen
        actionShelf={
          displayAccount && chainStateReady ? (
            <HomeQuickActions
              canConnect={walletConnectSigningAccountPresent}
              canSend={canSend}
              watchOnly={displayAccount.type === "watch"}
              connectLauncherRef={connectSheetLauncher}
              onConnect={() => openSheet("walletconnect", connectSheetLauncher)}
              onEarn={() => navigateOnce("/earn")}
              onReceive={() =>
                navigateOnce(
                  walletAssetScope !== "all" && chainSnapshot
                    ? {
                        pathname: "/receive",
                        params: { chainId: chainSnapshot.selected.id },
                      }
                    : "/receive",
                )
              }
              onSend={() => navigateOnce("/send")}
            />
          ) : undefined
        }
        contentStyle={styles.content}
        hero={
          displayAccount ? (
            <HomeAccountHeader
              accountAddress={displayAccount.address}
              accountLauncherRef={accountSheetLauncher}
              accountName={displayAccountName}
              accountType={displayAccount.type}
              addressCopied={addressCopied}
              networkColor={selectedChainColor}
              networkLauncherRef={networkSheetLauncher}
              networkName={selectedNetworkName}
              networkScope={walletAssetScope}
              onCopyAddress={() => void copyDisplayAddress()}
              onOpenAccount={() => openSheet("accounts", accountSheetLauncher)}
              onOpenNetwork={() => openSheet("network", networkSheetLauncher)}
            />
          ) : undefined
        }
        presentation="tab"
        refreshControl={
          displayAccount && chainSnapshot ? (
            <RefreshControl
              colors={[wrenColors.gold]}
              onRefresh={onWalletRefresh}
              progressBackgroundColor={wrenColors.panelStrong}
              refreshing={walletRefreshing}
              tintColor={wrenColors.gold}
            />
          ) : undefined
        }
        subtitle="Accounts, assets, and wallet actions."
        title="Wallet"
      >
        {recoverableVaultIds.length > 0 || pendingRecoveryActivation ? (
          <HomeVaultNotice
            actionLabel={
              pendingRecoveryActivation?.selectionCommitted
                ? "Finish secure access"
                : pendingRecoveryActivation
                  ? "Finish setup"
                  : "Continue setup"
            }
            busy={recoveryInProgress}
            busyLabel="Continuing…"
            error={recoveryError}
            message={
              pendingRecoveryActivation
                ? "The saved account still needs to finish secure activation."
                : `Wren did not finish securing ${
                    recoverableVaultIds.length === 1
                      ? "this wallet"
                      : `${recoverableVaultIds.length} wallets`
                  }. Continue from the last completed step.`
            }
            onPress={() => void recoverNextWallet()}
            title="Finish wallet setup"
          />
        ) : null}

        {displayAccount && !chainStateReady ? (
          <WrenStateView
            {...(chainLoadError
              ? {
                  actionLabel: "Try again",
                  onAction: () => void refreshChains(),
                }
              : {})}
            kind={chainLoadError ? "error" : "loading"}
            message={
              chainLoadError
                ? "Could not load the saved network registry."
                : "Loading the saved network registry…"
            }
            title={chainLoadError ? "Networks unavailable" : "Loading network"}
          />
        ) : displayAccount ? (
          <>
            <HomeBalanceSummary
              allNetworkNativeEquivalent={walletAssetScope === "all"}
              balanceError={
                walletAssetScope === "all"
                  ? enabledAssetPortfolios.phase === "error" ||
                    (balanceDisplayUnit === "native" &&
                      allNetworkNativeEquivalentUnavailable)
                  : nativeBalancePhase === "error" &&
                    balanceDisplayUnit === "native"
              }
              balanceText={displayedTotalBalanceText}
              balancesVisible={balancesVisible}
              displayUnit={balanceDisplayUnit}
              nativeSymbol={nativeCurrencySymbol}
              onTogglePrivacy={() =>
                void privacy.setGlobalHidden(balancesVisible)
              }
              onToggleUnit={() =>
                setBalanceDisplayUnit((unit) =>
                  unit === "fiat" ? "native" : "fiat",
                )
              }
              privacyError={privacy.error}
              privacySaving={privacy.saving}
            />

            {proposal ? (
              <Pressable
                ref={requestSheetLauncher}
                accessibilityHint="Review this WalletConnect request"
                accessibilityRole="button"
                onPress={() => openSheet("connections", requestSheetLauncher)}
                style={({ pressed }) => [
                  styles.requestBanner,
                  pressed && styles.pressed,
                ]}
              >
                <View style={styles.requestIndicator} />
                <View style={styles.requestCopy}>
                  <Text style={styles.requestTitle}>Connection request</Text>
                  <Text
                    numberOfLines={largeText ? 2 : 1}
                    style={styles.requestBody}
                  >
                    {proposalPresentation?.label ?? "Unknown app"}
                  </Text>
                  {walletConnect.state.proposals.length > 1 ? (
                    <Text style={styles.requestBody}>
                      and {walletConnect.state.proposals.length - 1} more
                    </Text>
                  ) : null}
                </View>
                <WrenIcon
                  color={wrenColors.textMuted}
                  name="chevron-right"
                  size={18}
                />
              </Pressable>
            ) : null}

            {walletAssetScope === "all" ? (
              <HomeAllAssetSection
                balancesVisible={balancesVisible}
                balancesStale={
                  enabledAssetPortfolios.phase === "ready" &&
                  enabledAssetPortfolios.stale
                }
                cached={
                  enabledAssetPortfolios.phase === "loading" &&
                  enabledPortfolio !== undefined
                }
                error={
                  enabledAssetPortfolios.phase === "error"
                    ? enabledAssetPortfolios.message
                    : undefined
                }
                hasUnavailable={allPortfolioPresentation.hasUnavailable}
                hasMore={
                  allPortfolioPresentation.count >
                  allPortfolioPresentation.items.length
                }
                hasUnpriced={allPortfolioPresentation.hasUnpriced}
                items={allPortfolioPresentation.items}
                loading={
                  enabledAssetPortfolios.phase === "loading" &&
                  enabledPortfolio === undefined
                }
                onOpenAll={() => navigateOnce("/assets?scope=all")}
                onOpenNative={(chainId) =>
                  isSendSupportedChain(chainId) &&
                  activeAccount?.type !== "watch"
                    ? navigateOnce({
                        pathname: "/send",
                        params: { asset: "native", chainId },
                      })
                    : navigateOnce({
                        pathname: "/receive",
                        params: { chainId },
                      })
                }
                onOpenToken={(contractAddress, chainId) =>
                  navigateOnce({
                    pathname: "/assets/[contractAddress]",
                    params: { contractAddress, chainId },
                  })
                }
                pricesStale={
                  enabledAssetPortfolioPrices.phase === "ready" &&
                  enabledAssetPortfolioPrices.stale === true
                }
              />
            ) : (
              <HomeAssetSection
                balancesVisible={balancesVisible}
                cached={
                  (assetPortfolio.phase === "ready" &&
                    assetPortfolio.cached === true) ||
                  ((assetPortfolioPrices.phase === "ready" ||
                    assetPortfolioPrices.phase === "loading") &&
                    assetPortfolioPrices.cached === true)
                }
                chainId={chainSnapshot?.selected.id ?? "eip155:1"}
                hasMore={
                  walletAssetInventory.length > walletAssetPreview.length
                }
                hasUnpriced={portfolioValuation.hasUnpriced}
                items={walletAssetPreview}
                nativeBalanceText={nativeBalanceText}
                nativeBalanceUnavailable={nativeBalancePhase === "error"}
                nativeName={
                  chainSnapshot?.selected.nativeCurrency.name ?? "Ethereum"
                }
                nativePrice={nativePricePresentation}
                nativeSymbol={
                  chainSnapshot?.selected.nativeCurrency.symbol ?? "ETH"
                }
                networkName={selectedNetworkName}
                onOpenAll={() => navigateOnce("/assets")}
                onOpenNative={() =>
                  chainSnapshot &&
                  isSendSupportedChain(chainSnapshot.selected.id) &&
                  activeAccount?.type !== "watch"
                    ? navigateOnce({
                        pathname: "/send",
                        params: {
                          asset: "native",
                          chainId: chainSnapshot.selected.id,
                        },
                      })
                    : navigateOnce(
                        chainSnapshot
                          ? {
                              pathname: "/receive",
                              params: { chainId: chainSnapshot.selected.id },
                            }
                          : "/receive",
                      )
                }
                onOpenToken={(contractAddress, chainId) =>
                  navigateOnce({
                    pathname: "/assets/[contractAddress]",
                    params: { contractAddress, chainId },
                  })
                }
                refreshFailed={
                  (assetPortfolio.phase === "ready" &&
                    assetPortfolio.refreshFailed === true) ||
                  ((assetPortfolioPrices.phase === "ready" ||
                    assetPortfolioPrices.phase === "loading") &&
                    assetPortfolioPrices.refreshFailed === true)
                }
                requestedPriceAssetIds={requestedPriceAssetIds}
                tokenPrices={tokenPricePresentations}
              />
            )}
          </>
        ) : accountRegistryFailed ? (
          <WrenStateView
            kind="error"
            message="Could not load the saved account registry."
            title="Accounts unavailable"
          />
        ) : !accountRegistryReady ? (
          <WrenStateView
            kind="loading"
            message="Loading the saved account registry…"
            title="Loading accounts"
          />
        ) : (
          <WrenEmptyState
            action={
              <WrenButton
                label="Add account"
                onPress={() => navigateOnce("/accounts")}
                style={styles.emptyAction}
              />
            }
            expanded
            image={emptyAccountsImage}
            imageStyle={styles.emptyArtworkShift}
            message="Add an address or create a wallet to begin."
            style={styles.accountEmpty}
            title="No accounts yet"
          />
        )}
      </WrenScreen>

      <WrenSheet
        {...(activeSheet === "wallet-call-status" && walletCallStatusMessage
          ? {
              announcement: `${walletCallStatusCopy(walletCallStatus?.status ?? 0).title}. ${walletCallStatusMessage}`,
            }
          : {})}
        dismissDisabled={selectingAccountId !== undefined || selectingNetwork}
        onClose={closeSheet}
        onShown={() => {
          sheetFlight.release();
          if (activeSheet === "wallet-call-status") {
            walletConnect.confirmWalletCallStatusShown();
          }
        }}
        title={
          activeSheet === "accounts"
            ? "Accounts"
            : activeSheet === "network"
              ? "Network scope"
              : activeSheet === "wallet-call-status"
                ? "Request status"
                : "Wallet"
        }
        visible={
          activeSheet === "accounts" ||
          activeSheet === "network" ||
          activeSheet === "wallet-call-status"
        }
      >
        {activeSheet === "wallet-call-status" && walletCallStatus ? (
          <WrenStateView
            kind={walletCallStatus.status >= 400 ? "error" : "empty"}
            message={walletCallStatusMessage ?? "Status is unavailable."}
            title={walletCallStatusCopy(walletCallStatus.status).title}
          />
        ) : activeSheet === "accounts" ? (
          <>
            {accountRegistryFailed ? (
              <Text accessibilityRole="alert" style={styles.error}>
                Could not load some saved accounts. The list may be incomplete.
              </Text>
            ) : !accountRegistryReady ? (
              <Text accessibilityLiveRegion="polite" style={styles.sheetBody}>
                Loading saved accounts…
              </Text>
            ) : null}
            {walletConnect.state.sessions > 0 ? (
              <Text style={styles.sheetBody}>
                Switching accounts disconnects {walletConnect.state.sessions}{" "}
                connected {walletConnect.state.sessions === 1 ? "app" : "apps"}.
              </Text>
            ) : null}
            {accountRegistryReady && accounts.length === 0 ? (
              <WrenStateView
                actionLabel="Open Accounts"
                kind="empty"
                message="Open Accounts to add a watch account."
                onAction={() => {
                  setActiveSheet(null);
                  if (sheet) router.setParams({ origin: "", sheet: "" });
                  navigateOnce("/accounts");
                }}
                title="No accounts"
              />
            ) : (
              <WrenFilmFrame>
                <View accessibilityRole="radiogroup">
                  {accounts.map((account, index) => {
                    const selected = activeAccount?.id === account.id;
                    const busy = selectingAccountId !== undefined;
                    const label =
                      accountSheetLabels[account.id] ??
                      (account.type === "watch"
                        ? "Watch account"
                        : "Local wallet");
                    return (
                      <HomeRadioRow
                        accessibilityLabel={`${label}, address ${account.address}${selected ? ", selected" : ""}`}
                        busy={selectingAccountId === account.id}
                        checked={selected}
                        disabled={busy}
                        key={account.id}
                        onPress={() => void chooseAccount(account.id)}
                        separated={index > 0}
                        leading={
                          <View style={styles.sheetAccountMark}>
                            <WrenIcon
                              color={wrenColors.gold}
                              name={
                                account.type === "watch" ? "account" : "wallet"
                              }
                              size={18}
                            />
                          </View>
                        }
                        subtitle={compactAddress(account.address)}
                        title={label}
                      />
                    );
                  })}
                </View>
              </WrenFilmFrame>
            )}
            {accountSelectionError ? (
              <Text accessibilityRole="alert" style={styles.error}>
                {accountSelectionError}
              </Text>
            ) : null}
            {pendingAccountSettlementId ? (
              <WrenButton
                busy={selectingAccountId === pendingAccountSettlementId}
                busyLabel="Finishing secure access…"
                disabled={selectingAccountId !== undefined}
                label="Finish secure access"
                onPress={() => void chooseAccount(pendingAccountSettlementId)}
                variant="secondary"
              />
            ) : null}
          </>
        ) : activeSheet === "network" ? (
          <>
            {chainSnapshot ? (
              <NetworkScopeChooser
                chains={chainSnapshot.chains}
                disabled={selectingNetwork}
                onChooseAll={() => void chooseNetworkScope("all")}
                onChooseChain={(chain) => void chooseNetworkScope(chain.id)}
                scope={walletAssetScope}
              />
            ) : (
              <WrenStateView
                actionLabel="Try again"
                kind={chainLoadError ? "error" : "loading"}
                message={
                  chainLoadError
                    ? "Could not load enabled networks."
                    : "Loading enabled networks…"
                }
                onAction={() => void refreshChains()}
                title={
                  chainLoadError ? "Networks unavailable" : "Loading networks"
                }
              />
            )}
            {selectingNetwork || networkSelectionError ? (
              <Text
                accessibilityLiveRegion="polite"
                style={
                  networkSelectionError ? styles.error : wrenTextStyles.small
                }
              >
                {networkSelectionError ?? "Selecting network…"}
              </Text>
            ) : null}
            <WrenButton
              disabled={selectingNetwork}
              label="Manage networks"
              onPress={() => {
                setActiveSheet(null);
                navigateOnce("/networks");
              }}
              variant="secondary"
            />
          </>
        ) : null}
      </WrenSheet>
      <WrenReviewOverlay
        cancelLabel="Keep current network"
        confirmLabel="Switch network"
        consequence="This changes Wren’s active network everywhere, including the wallet view and connected-app requests."
        onCancel={() => resolveChainSwitch(false)}
        onConfirm={() => resolveChainSwitch(true)}
        title={
          chainSwitchRequest
            ? `Switch to ${chainSwitchRequest.chainName}?`
            : "Switch network?"
        }
        visible={
          activeSheet === "chain-switch" && chainSwitchRequest !== undefined
        }
      >
        {chainSwitchRequest ? (
          <View style={styles.chainSwitchFacts}>
            <Text style={styles.sheetBody}>
              {chainSwitchRequest.requester.label} requested this network.
            </Text>
            {chainSwitchRequest.requester.url ? (
              <Text selectable style={styles.chainSwitchTechnical}>
                {chainSwitchRequest.requester.url}
              </Text>
            ) : null}
            <Text selectable style={styles.chainSwitchTechnical}>
              {chainSwitchRequest.chainId}
            </Text>
          </View>
        ) : null}
      </WrenReviewOverlay>
      <HomeWalletConnectPresenter
        activeAccountPresent={activeAccount !== undefined}
        activeSurface={
          activeSheet === "connections" || activeSheet === "walletconnect"
            ? activeSheet
            : null
        }
        canPair={canPair}
        configuredChains={chainSnapshot?.chains ?? []}
        controller={walletConnect}
        currentTimeSeconds={currentTimeSeconds}
        disconnectStatus={disconnectStatus}
        disconnectStatusTarget={disconnectStatusTarget}
        onApproveProposal={(proposalId, expected) =>
          void approveProposal(proposalId, expected)
        }
        onClose={closeSheet}
        onDisconnectAll={confirmDisconnectAllSessions}
        onDisconnectSession={confirmDisconnectSession}
        onPair={() => void pair()}
        onPairScannedUri={pairScannedUri}
        onRejectProposal={() => void rejectProposal()}
        onSetPairingMode={setPairingMode}
        onSetPairingUri={setPairingUri}
        onSetSurface={setActiveSheet}
        onShown={sheetFlight.release}
        pairingMode={pairingModeFromLifecycle}
        pairingUri={pairingUri}
        routeFocused={routeFocused}
        signingAccountPresent={walletConnectSigningAccountPresent}
        proposalAuthority={{
          ...walletConnectAuthority,
          account: walletConnectAuthority.account
            ? {
                ...walletConnectAuthority.account,
                label:
                  accountSheetLabels[walletConnectAuthority.account.id] ??
                  walletConnectAuthority.account.label,
              }
            : undefined,
        }}
      />
      <WrenReviewOverlay
        confirmLabel="Disconnect all"
        consequence="Every WalletConnect session for this account will end. Apps must connect again to request access."
        {...(disconnectStatus
          ? { dismissRestoreFocusRef: disconnectStatusTarget }
          : {})}
        kind="destructive"
        onCancel={cancelDisconnectReview}
        onConfirm={() => void confirmDisconnectReview()}
        pending={walletConnect.busy}
        pendingLabel="Disconnecting…"
        restoreFocusRef={disconnectRestoreTarget}
        title="Disconnect all apps?"
        visible={disconnectReview !== undefined}
      />
    </>
  );
}

function HomeRadioRow({
  accessibilityLabel,
  busy = false,
  checked,
  disabled = false,
  leading,
  onPress,
  separated,
  subtitle,
  title,
}: Readonly<{
  accessibilityLabel: string;
  busy?: boolean;
  checked: boolean;
  disabled?: boolean;
  leading: ReactNode;
  onPress: () => void;
  separated: boolean;
  subtitle: string;
  title: string;
}>) {
  return (
    <WrenListRow
      {...(busy ? { accessibilityHint: "Selection in progress" } : {})}
      accessibilityLabel={accessibilityLabel}
      accessibilityRole="radio"
      disabled={disabled}
      leading={leading}
      leadingTreatment="flat"
      onPress={onPress}
      selected={checked}
      showChevron={false}
      style={separated ? styles.selectionRowSeparated : undefined}
      subtitle={subtitle}
      title={title}
    />
  );
}

function homeAllAssetQuote(
  presentation: ReturnType<typeof createAssetPricePresentation> | undefined,
  loading: boolean,
): AssetBalanceQuote {
  if (!presentation) {
    return Object.freeze({
      accessibilityLabel: loading ? "Price loading" : "Price unavailable",
      changePercent: loading ? "…" : "—%",
      changeTone: "neutral" as const,
      positionValue: loading ? "$ …" : "$ —",
      unitPrice: loading ? "$ …" : "$ —",
    });
  }
  const changeTone =
    presentation.changeBasisPoints === null ||
    presentation.changeBasisPoints === 0n
      ? "neutral"
      : presentation.changeBasisPoints > 0n
        ? "positive"
        : "negative";
  return Object.freeze({
    accessibilityLabel: `${presentation.unitPrice} unit price, ${presentation.changePercent} over 24 hours, ${presentation.holdingValue} holding value`,
    changePercent: presentation.changePercent,
    changeTone,
    positionValue: presentation.holdingValue,
    unitPrice: presentation.unitPrice,
  });
}

const styles = StyleSheet.create({
  content: {
    paddingBottom: wrenSpace[4],
    paddingHorizontal: wrenSpace[4],
    paddingTop: 0,
  },
  requestBanner: {
    alignItems: "center",
    backgroundColor: wrenColors.mossSoft,
    borderColor: wrenColors.mossBorder,
    borderWidth: 1,
    borderRadius: wrenRadii.control,
    flexDirection: "row",
    gap: wrenSpace[3],
    minHeight: 56,
    paddingHorizontal: wrenSpace[3],
  },
  requestIndicator: {
    backgroundColor: wrenColors.moss,
    borderRadius: 5,
    height: 10,
    width: 10,
  },
  requestCopy: { flex: 1 },
  requestTitle: {
    color: wrenColors.textPrimary,
    fontFamily: wrenFonts.uiSemibold,
    fontSize: 14,
    lineHeight: 19,
  },
  requestBody: {
    color: wrenColors.textTertiary,
    fontFamily: wrenFonts.uiRegular,
    fontSize: 12,
    lineHeight: 16,
    marginTop: 2,
  },
  accountEmpty: { marginTop: wrenSpace[6] },
  emptyArtworkShift: { transform: [{ translateX: 10 }] },
  emptyAction: { minWidth: 136 },
  selectionRowSeparated: {
    borderTopColor: wrenColors.separator,
    borderTopWidth: 1,
  },
  sheetAccountMark: {
    alignItems: "center",
    backgroundColor: wrenColors.goldSoft,
    borderRadius: wrenRadii.icon,
    height: 34,
    justifyContent: "center",
    width: 34,
  },
  sheetBody: {
    color: wrenColors.textTertiary,
    fontFamily: wrenFonts.uiRegular,
    fontSize: 14,
    lineHeight: 20,
    marginBottom: wrenSpace[4],
    marginTop: wrenSpace[2],
  },
  chainSwitchFacts: { gap: wrenSpace[2] },
  chainSwitchTechnical: {
    ...wrenTextStyles.mono,
    color: wrenColors.textMuted,
  },
  error: {
    color: wrenColors.danger,
    fontFamily: wrenFonts.uiRegular,
    fontSize: 13,
    lineHeight: 18,
    marginVertical: wrenSpace[2],
  },
  pressed: { backgroundColor: wrenColors.mossBorder },
});
