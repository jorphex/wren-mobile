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
  findNodeHandle,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";

import { selectCurrentAccount } from "../../src/application/accountRegistry";
import { accountDisplayLabels } from "../../src/application/accountLabels";
import {
  readChainRegistry,
  selectHomeChain,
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
import {
  nativeAuthorityCoordinator,
  recoverInterruptedSecretAccount,
  verifySeedBackup,
} from "../../src/application/nativeSecretAccounts";
import { useAccountRegistry } from "../../src/application/useAccountRegistry";
import { useAccountProfiles } from "../../src/application/useAccountProfiles";
import {
  convertUsdMicrosToNativeBaseUnits,
  createAssetPricePresentation,
  formatUsdMicros,
} from "../../src/application/assetPricePresentation";
import type { AssetPortfolioPriceEntry } from "../../src/domain/assetPortfolioPrice";
import type { Eip155ChainId } from "../../src/domain/chain";
import type { BalancePrivacyScope } from "../../src/domain/balancePrivacy";
import { WrenButton } from "../../src/components/WrenButton";
import { WrenEmptyState } from "../../src/components/WrenEmptyState";
import { WrenIcon } from "../../src/components/WrenIcon";
import { WrenStateView } from "../../src/components/WrenStateView";
import { useSingleAction } from "../../src/components/useSingleAction";
import { useSingleNavigation } from "../../src/components/useSingleNavigation";
import { WrenSheet } from "../../src/components/WrenSheet";
import { WrenScreen } from "../../src/components/WrenScreen";
import { WrenReviewOverlay } from "../../src/components/WrenReviewOverlay";
import { assetChainColorFor } from "../../src/components/assets/AssetMark";
import { useBalancePrivacyPresentation } from "../../src/components/assets/useBalancePrivacyPresentation";
import {
  compareHomeWalletAssets,
  HomeAssetSection,
  type HomeWalletAssetInventoryItem,
} from "../../src/components/home/HomeAssetSection";
import { HomeAccountHeader } from "../../src/components/home/HomeAccountHeader";
import { HomeBalanceSummary } from "../../src/components/home/HomeBalanceSummary";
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
  wrenColors,
  wrenFonts,
  wrenRadii,
  wrenSpace,
  wrenTextScale,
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
type BalanceDisplayUnit = "fiat" | "native";
type WalletConnectPairingMode = "scanner" | "paste" | "waiting";
type DisconnectReview =
  | Readonly<{ kind: "all"; launcher: RefObject<unknown> }>
  | Readonly<{
      id: string;
      kind: "session";
      label: string;
      origin: string | null;
      launcher: RefObject<unknown>;
    }>;

const emptyAccountsImage =
  require("../../assets/ui/empty-accounts-v2.png") as number;
const EMPTY_PORTFOLIO_TOKENS = Object.freeze(
  [],
) as AssetPortfolioSnapshot["tokens"];
const MAX_WALLET_ASSET_PREVIEW = 7;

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
  const { fontScale } = useWindowDimensions();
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
  const [selectingAccountId, setSelectingAccountId] = useState<string>();
  const [accountSelectionError, setAccountSelectionError] = useState<string>();
  const [chainSnapshot, setChainSnapshot] = useState<ChainRegistrySnapshot>();
  const [chainStateReady, setChainStateReady] = useState(false);
  const [chainLoadError, setChainLoadError] = useState(false);
  const [selectingChainId, setSelectingChainId] = useState<Eip155ChainId>();
  const [chainSelectionError, setChainSelectionError] = useState<string>();
  const chainRefreshGeneration = useRef(0);
  const [backupError, setBackupError] = useState<string>();
  const [backupInProgress, setBackupInProgress] = useState(false);
  const [recoveryError, setRecoveryError] = useState<string>();
  const [recoveryInProgress, setRecoveryInProgress] = useState(false);
  const [copyFeedback, setCopyFeedback] = useState<"address" | undefined>();
  const [balanceDisplayUnit, setBalanceDisplayUnit] =
    useState<BalanceDisplayUnit>("fiat");
  const [walletRefreshing, setWalletRefreshing] = useState(false);
  const pullRefreshSawLoading = useRef(false);
  const [activeSheet, setActiveSheet] = useState<HomeSheet>(null);
  const [disconnectReview, setDisconnectReview] = useState<DisconnectReview>();
  const disconnectReviewOpen = useRef(false);
  const [currentTimeSeconds, setCurrentTimeSeconds] = useState(() =>
    Math.floor(Date.now() / 1_000),
  );
  const sheetLauncher = useRef<number | null>(null);
  const pendingSheetFocusRestore = useRef<number | null>(null);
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

  useEffect(
    () => () => {
      if (focusRestoreTimer.current) clearTimeout(focusRestoreTimer.current);
      if (copyFeedbackTimer.current) clearTimeout(copyFeedbackTimer.current);
    },
    [],
  );

  const restoreSheetFocus = useCallback((launcher: number | null) => {
    if (launcher === null) return;
    if (AppState.currentState !== "active") {
      pendingSheetFocusRestore.current = launcher;
      return;
    }
    if (focusRestoreTimer.current) clearTimeout(focusRestoreTimer.current);
    focusRestoreTimer.current = setTimeout(() => {
      AccessibilityInfo.setAccessibilityFocus(launcher);
      focusRestoreTimer.current = null;
    }, 350);
  }, []);

  const openSheet = useCallback(
    (
      nextSheet: Exclude<HomeSheet, null>,
      launcher?: React.ElementRef<typeof Pressable> | null,
    ) => {
      sheetFlight.run(() => {
        sheetLauncher.current = launcher ? findNodeHandle(launcher) : null;
        if (nextSheet === "walletconnect") setPairingMode("scanner");
        setActiveSheet(nextSheet);
      });
    },
    [sheetFlight],
  );

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (nextState) => {
      if (nextState !== "active") {
        setPairingUri("");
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
  }, [restoreSheetFocus, systemActionFlight]);
  const {
    authority: walletConnectAuthority,
    controller: walletConnect,
    vault,
  } = useWalletConnectContext();
  const walletCallStatus = walletConnect.state.walletCallStatus;
  const chainSwitchRequest = walletConnect.state.chainSwitch;
  useFocusEffect(
    useCallback(() => {
      setRouteFocused(true);
      if (
        !walletCallStatus &&
        (sheet === "accounts" ||
          sheet === "connections" ||
          sheet === "walletconnect")
      ) {
        setActiveSheet(sheet);
      }
      return () => {
        setRouteFocused(false);
        disconnectReviewOpen.current = false;
        setDisconnectReview(undefined);
        systemActionFlight.release();
      };
    }, [sheet, systemActionFlight, walletCallStatus]),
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
      sheetLauncher.current = findNodeHandle(accountSheetLauncher.current);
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
  const assetPortfolio = useAssetPortfolio(database);

  const refreshChains = useCallback(async () => {
    const generation = ++chainRefreshGeneration.current;
    try {
      const next = await readChainRegistry(database);
      if (generation !== chainRefreshGeneration.current) return;
      setChainSnapshot(next);
      setChainStateReady(true);
      setChainLoadError(false);
    } catch {
      if (generation !== chainRefreshGeneration.current) return;
      setChainSnapshot(undefined);
      setChainStateReady(false);
      setChainLoadError(true);
    }
  }, [database]);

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

  const chooseAccount = async (accountId: (typeof accounts)[number]["id"]) => {
    if (
      selectingAccountId ||
      !activeAccount ||
      accountId === activeAccount.id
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
      closeSheet();
      AccessibilityInfo.announceForAccessibility(`${selectedLabel} selected`);
    } catch {
      setAccountSelectionError(
        "This account could not be selected. Try again.",
      );
    } finally {
      setSelectingAccountId(undefined);
    }
  };

  const chooseNetwork = async (chainId: Eip155ChainId) => {
    if (selectingChainId || chainSnapshot?.selected.id === chainId) return;
    setSelectingChainId(chainId);
    setChainSelectionError(undefined);
    try {
      await selectHomeChain(database, nativeAuthorityCoordinator, chainId);
      setActiveSheet(null);
    } catch {
      setChainSelectionError("This network could not be selected. Try again.");
    } finally {
      setSelectingChainId(undefined);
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

  const disconnectAllSessions = async () => {
    try {
      await walletConnect.disconnectAllSessions();
    } catch {
      // The hook owns the user-safe failure state.
    }
  };

  const disconnectSession = async (id: string) => {
    try {
      await walletConnect.disconnectSession(id);
    } catch {
      // The hook owns the user-safe failure state.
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
    systemActionFlight.run(() => {
      disconnectReviewOpen.current = true;
      setDisconnectReview({
        id,
        kind: "session",
        label: requester.label,
        origin: requester.url,
        launcher,
      });
      systemActionFlight.release();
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
    if (review.kind === "all") await disconnectAllSessions();
    else await disconnectSession(review.id);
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
  const canPair =
    !walletConnect.busy &&
    walletConnect.state.status === "ready" &&
    Boolean(activeAccount) &&
    pairingUri.trim().length > 0;
  const canSend =
    activeAccount?.type !== "watch" &&
    Boolean(activeAccount) &&
    vault.phase === "ready" &&
    vault.status.canSignNativeTransfer === true;
  const pendingBackupVaultIds =
    vault.phase === "ready" ? vault.pendingBackupVaultIds : [];
  const recoverableVaultIds =
    vault.phase === "ready" ? vault.recoverableVaultIds : [];
  const visiblePortfolio: AssetPortfolioSnapshot | undefined =
    assetPortfolio.phase === "ready" &&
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
  const privacyScopes = useMemo<readonly BalancePrivacyScope[]>(
    () =>
      activeAccount
        ? visibleTokens.map((token) => {
            const definition = assetPortfolioTokenDefinition(token);
            return Object.freeze({
              accountId: activeAccount.id,
              chainId: definition.chainId,
              assetId: definition.assetId as BalancePrivacyScope["assetId"],
            });
          })
        : [],
    [activeAccount, visibleTokens],
  );
  const privacy = useBalancePrivacyPresentation(database, privacyScopes);
  const balancesVisible = !privacy.accountValuesHidden;
  const assetPortfolioPrices = useAssetPortfolioPrices(
    database,
    visiblePortfolio,
  );
  const onWalletRefresh = useCallback(() => {
    pullRefreshSawLoading.current = false;
    setWalletRefreshing(true);
    assetPortfolio.refresh();
  }, [assetPortfolio]);
  const assetPortfolioRefreshing =
    assetPortfolio.phase === "ready" && assetPortfolio.refreshing;
  useEffect(() => {
    if (!walletRefreshing) return;
    const loading =
      assetPortfolio.phase === "loading" ||
      assetPortfolioRefreshing ||
      assetPortfolioPrices.phase === "loading";
    if (loading) {
      pullRefreshSawLoading.current = true;
    } else if (pullRefreshSawLoading.current) {
      pullRefreshSawLoading.current = false;
      setWalletRefreshing(false);
    }
  }, [
    assetPortfolio.phase,
    assetPortfolioPrices.phase,
    assetPortfolioRefreshing,
    walletRefreshing,
  ]);
  const nativeBalancePhase = !activeAccount
    ? "idle"
    : assetPortfolio.phase === "loading" || !visiblePortfolio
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
        ? "Balance unavailable"
        : "—";
  const priceEntries = useMemo(() => {
    const snapshot =
      assetPortfolioPrices.phase === "ready" ||
      assetPortfolioPrices.phase === "loading"
        ? assetPortfolioPrices.snapshot
        : undefined;
    if (!snapshot) return undefined;
    const entries = new Map<string, AssetPortfolioPriceEntry>();
    for (const chain of snapshot.chains) {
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
  }, [assetPortfolioPrices]);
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
  const displayAccount = activeAccount;
  const accountRegistryReady = accountRegistry.phase === "ready";
  const accountRegistryFailed = accountRegistry.phase === "error";
  const selectedChainColor = assetChainColorFor(
    chainSnapshot?.selected.id ?? "",
  );
  const displayAccountName = activeAccount
    ? (accountSheetLabels[activeAccount.id] ??
      (activeAccount.type === "watch" ? "Watch account" : "Local wallet"))
    : "No account";
  const selectedNetworkName = chainSnapshot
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
      await Clipboard.setStringAsync(displayAccount.address);
      setCopiedFeedback();
      AccessibilityInfo.announceForAccessibility("Address copied");
    } catch {
      AccessibilityInfo.announceForAccessibility("Address could not be copied");
    }
  };
  const backUpNextWallet = async () => {
    const vaultId = pendingBackupVaultIds[0];
    if (!vaultId || backupInProgress) return;

    setBackupError(undefined);
    setBackupInProgress(true);
    try {
      const result = await verifySeedBackup(database, vaultId);
      if (result.outcome === "verified") vault.refresh();
    } catch {
      setBackupError("Backup verification could not be completed. Try again.");
    } finally {
      setBackupInProgress(false);
    }
  };
  const recoverNextWallet = async () => {
    const vaultId = recoverableVaultIds[0];
    if (!vaultId || recoveryInProgress) return;

    setRecoveryError(undefined);
    setRecoveryInProgress(true);
    try {
      const result = await recoverInterruptedSecretAccount(database, vaultId);
      if (result.outcome === "admitted") vault.refresh();
    } catch {
      setRecoveryError("Could not finish setup. Try again.");
    } finally {
      setRecoveryInProgress(false);
    }
  };

  const closeSheet = () => {
    if (
      walletConnect.busy &&
      (activeSheet === "connections" || activeSheet === "walletconnect")
    )
      return;
    if (activeSheet === "wallet-call-status") {
      walletConnect.dismissWalletCallStatus();
    }
    if (activeSheet === "chain-switch") {
      walletConnect.resolveChainSwitch(false);
    }
    sheetFlight.release();
    setPairingUri("");
    setPairingMode("scanner");
    setActiveSheet(null);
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

  const resolveChainSwitch = (approved: boolean) => {
    walletConnect.resolveChainSwitch(approved);
    setActiveSheet(null);
  };

  return (
    <>
      <WrenScreen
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
              onCopyAddress={() => void copyDisplayAddress()}
              onOpenAccount={() =>
                openSheet("accounts", accountSheetLauncher.current)
              }
              onOpenNetwork={() =>
                openSheet("network", networkSheetLauncher.current)
              }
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
        {recoverableVaultIds.length > 0 ? (
          <HomeVaultNotice
            actionLabel="Continue setup"
            busy={recoveryInProgress}
            busyLabel="Continuing…"
            error={recoveryError}
            message={`Wren did not finish securing ${
              recoverableVaultIds.length === 1
                ? "this wallet"
                : `${recoverableVaultIds.length} wallets`
            }. Continue from the last completed step.`}
            onPress={() => void recoverNextWallet()}
            title="Finish wallet setup"
          />
        ) : null}

        {pendingBackupVaultIds.length > 0 ? (
          <HomeVaultNotice
            actionLabel="Verify backup"
            busy={backupInProgress}
            busyLabel="Verifying…"
            error={backupError}
            message={
              pendingBackupVaultIds.length === 1
                ? "Your recovery phrase backup is not verified. You need it to restore this wallet if this device is lost."
                : `${pendingBackupVaultIds.length} recovery phrase backups are not verified. You need them to restore these wallets if this device is lost.`
            }
            onPress={() => void backUpNextWallet()}
            title="Back up your wallet"
          />
        ) : null}

        {proposal ? (
          <Pressable
            ref={requestSheetLauncher}
            accessibilityHint="Review this WalletConnect request"
            accessibilityRole="button"
            onPress={() =>
              openSheet("connections", requestSheetLauncher.current)
            }
            style={({ pressed }) => [
              styles.requestBanner,
              pressed && styles.pressed,
            ]}
          >
            <View style={styles.requestIndicator} />
            <View style={styles.requestCopy}>
              <Text style={styles.requestTitle}>Connection request</Text>
              <Text
                numberOfLines={fontScale >= wrenTextScale.extraLarge ? 2 : 1}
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
                ? "The saved network registry could not be loaded."
                : "Reading the saved network registry."
            }
            title={chainLoadError ? "Networks unavailable" : "Loading network"}
          />
        ) : displayAccount ? (
          <>
            <HomeBalanceSummary
              balanceError={
                nativeBalancePhase === "error" &&
                balanceDisplayUnit === "native"
              }
              balanceText={totalBalanceText}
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

            <HomeQuickActions
              canConnect={Boolean(activeAccount)}
              canSend={canSend}
              connectLauncherRef={connectSheetLauncher}
              onConnect={() =>
                openSheet("walletconnect", connectSheetLauncher.current)
              }
              onEarn={() => navigateOnce("/earn")}
              onReceive={() => navigateOnce("/receive")}
              onSend={() => navigateOnce("/send")}
            />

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
              count={walletAssetInventory.length}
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
              onOpenToken={(contractAddress, chainId) =>
                navigateOnce({
                  pathname: "/assets/[contractAddress]",
                  params: { contractAddress, chainId },
                })
              }
              requestedPriceAssetIds={requestedPriceAssetIds}
              tokenPrices={tokenPricePresentations}
            />
          </>
        ) : !accountRegistryReady ? (
          <WrenStateView
            kind="loading"
            message="Reading the saved account registry."
            title="Loading accounts"
          />
        ) : accountRegistryFailed ? (
          <WrenStateView
            kind="error"
            message="The saved account registry could not be loaded."
            title="Accounts unavailable"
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
        dismissDisabled={
          selectingAccountId !== undefined || selectingChainId !== undefined
        }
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
              ? "Choose network"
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
            {!accountRegistryReady ? (
              <Text accessibilityLiveRegion="polite" style={styles.sheetBody}>
                Loading saved accounts…
              </Text>
            ) : accountRegistryFailed ? (
              <Text accessibilityRole="alert" style={styles.error}>
                Some saved accounts could not be loaded. Empty results may be
                incomplete.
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
              <View accessibilityRole="radiogroup">
                {accounts.map((account) => {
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
            )}
            {accountSelectionError ? (
              <Text accessibilityRole="alert" style={styles.error}>
                {accountSelectionError}
              </Text>
            ) : null}
          </>
        ) : activeSheet === "network" ? (
          <>
            <Text style={styles.sheetBody}>
              Choose the network shown in Wallet. Enabled networks remain
              available to connected apps.
            </Text>
            {chainSnapshot ? (
              <View accessibilityRole="radiogroup">
                {chainSnapshot.chains
                  .filter((chain) => chain.enabled)
                  .map((chain) => {
                    const selected = chain.id === chainSnapshot.selected.id;
                    const busy = selectingChainId !== undefined;
                    const name = networkPresentationName(chain.id, chain.name);
                    return (
                      <HomeRadioRow
                        accessibilityLabel={`${name}, ${chain.id}${selected ? ", selected" : ""}`}
                        busy={selectingChainId === chain.id}
                        checked={selected}
                        disabled={busy}
                        key={chain.id}
                        onPress={() => void chooseNetwork(chain.id)}
                        leading={
                          <View style={styles.networkChoiceMark}>
                            <View
                              style={[
                                styles.networkChoiceIndicator,
                                {
                                  backgroundColor: assetChainColorFor(chain.id),
                                },
                              ]}
                            />
                          </View>
                        }
                        subtitle={chain.id}
                        title={name}
                      />
                    );
                  })}
              </View>
            ) : (
              <WrenStateView
                actionLabel="Try again"
                kind={chainLoadError ? "error" : "loading"}
                message={
                  chainLoadError
                    ? "Enabled networks could not be loaded."
                    : "Reading enabled networks."
                }
                onAction={() => void refreshChains()}
                title={
                  chainLoadError ? "Networks unavailable" : "Loading networks"
                }
              />
            )}
            {chainSelectionError ? (
              <Text accessibilityRole="alert" style={styles.error}>
                {chainSelectionError}
              </Text>
            ) : null}
            <WrenButton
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
            <Text selectable style={styles.chainSwitchTechnical}>
              {chainSwitchRequest.chainId}
            </Text>
          </View>
        ) : null}
      </WrenReviewOverlay>
      <HomeWalletConnectPresenter
        activeAccountPresent={walletConnectAuthority.account !== undefined}
        activeSurface={
          activeSheet === "connections" || activeSheet === "walletconnect"
            ? activeSheet
            : null
        }
        canPair={canPair}
        configuredChains={chainSnapshot?.chains ?? []}
        controller={walletConnect}
        currentTimeSeconds={currentTimeSeconds}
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
        pairingMode={pairingMode}
        pairingUri={pairingUri}
        routeFocused={routeFocused}
        proposalAuthority={walletConnectAuthority}
      />
      <WrenReviewOverlay
        confirmLabel={
          disconnectReview?.kind === "all" ? "Disconnect all" : "Disconnect"
        }
        consequence={
          disconnectReview?.kind === "all"
            ? "Every WalletConnect session for this account will end. Apps must connect again to request access."
            : disconnectReview?.kind === "session" && disconnectReview.origin
              ? `This ends the WalletConnect session for ${disconnectReview.origin}.`
              : "This WalletConnect session will end."
        }
        kind="destructive"
        onCancel={cancelDisconnectReview}
        onConfirm={() => void confirmDisconnectReview()}
        pending={walletConnect.busy}
        pendingLabel="Disconnecting…"
        {...(disconnectReview && {
          restoreFocusRef: disconnectReview.launcher,
        })}
        title={
          disconnectReview?.kind === "all"
            ? "Disconnect all apps?"
            : `Disconnect ${disconnectReview?.kind === "session" ? disconnectReview.label : "app"}?`
        }
        visible={disconnectReview !== undefined}
      />
    </>
  );
}

function HomeRadioRow({
  accessibilityLabel,
  busy,
  checked,
  disabled,
  leading,
  onPress,
  subtitle,
  title,
}: Readonly<{
  accessibilityLabel: string;
  busy: boolean;
  checked: boolean;
  disabled: boolean;
  leading: ReactNode;
  onPress: () => void;
  subtitle: string;
  title: string;
}>) {
  return (
    <Pressable
      accessibilityLabel={accessibilityLabel}
      accessibilityRole="radio"
      accessibilityState={{ busy, checked, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.selectionRow,
        pressed && !disabled && styles.selectionRowPressed,
      ]}
    >
      {leading}
      <View style={styles.selectionRowCopy}>
        <Text style={styles.selectionRowTitle}>{title}</Text>
        <Text style={styles.selectionRowSubtitle}>{subtitle}</Text>
      </View>
      {checked ? <Text style={styles.activeTag}>Selected</Text> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  content: {
    paddingBottom: 36,
    paddingHorizontal: wrenSpace[5],
    paddingTop: 0,
  },
  requestBanner: {
    alignItems: "center",
    backgroundColor: wrenColors.mossSoft,
    borderColor: wrenColors.mossBorder,
    borderRadius: wrenRadii.sm,
    borderWidth: 1,
    flexDirection: "row",
    gap: wrenSpace[3],
    marginBottom: wrenSpace[4],
    minHeight: 62,
    paddingHorizontal: wrenSpace[4],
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
  },
  requestBody: {
    color: wrenColors.textTertiary,
    fontFamily: wrenFonts.uiRegular,
    fontSize: 12,
    marginTop: 2,
  },
  accountEmpty: { marginTop: wrenSpace[6] },
  emptyArtworkShift: { transform: [{ translateX: 10 }] },
  emptyAction: { minWidth: 136 },
  selectionRow: {
    alignItems: "center",
    flexDirection: "row",
    minHeight: 62,
  },
  selectionRowPressed: { backgroundColor: wrenColors.hover },
  sheetAccountMark: {
    alignItems: "center",
    backgroundColor: wrenColors.goldSoft,
    borderRadius: wrenRadii.control,
    height: 38,
    justifyContent: "center",
    marginRight: wrenSpace[3],
    width: 38,
  },
  selectionRowCopy: { flex: 1 },
  selectionRowTitle: {
    ...wrenTextStyles.body,
    fontFamily: wrenFonts.uiMedium,
  },
  selectionRowSubtitle: {
    ...wrenTextStyles.mono,
    color: wrenColors.textMuted,
    marginTop: 3,
  },
  networkChoiceMark: {
    alignItems: "center",
    backgroundColor: wrenColors.goldSoft,
    borderRadius: wrenRadii.control,
    height: 38,
    justifyContent: "center",
    marginRight: wrenSpace[3],
    width: 38,
  },
  networkChoiceIndicator: {
    borderRadius: 6,
    height: 12,
    width: 12,
  },
  activeTag: {
    ...wrenTextStyles.caption,
    color: wrenColors.moss,
    fontFamily: wrenFonts.uiMedium,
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
  pressed: { opacity: 0.74, transform: [{ translateY: 1 }] },
});
