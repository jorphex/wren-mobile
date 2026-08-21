import { StatusBar } from "expo-status-bar";
import * as Clipboard from "expo-clipboard";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { useSQLiteContext } from "expo-sqlite";
import {
  forwardRef,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AccessibilityInfo,
  Alert,
  AppState,
  findNodeHandle,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { selectCurrentAccount } from "../../src/application/accountRegistry";
import { accountDisplayLabels } from "../../src/application/accountLabels";
import {
  readChainRegistry,
  selectHomeChain,
  subscribeToChainRegistry,
  type ChainRegistrySnapshot,
} from "../../src/application/chainRegistry";
import { useWalletConnect } from "../../src/application/useWalletConnect";
import { useWalletCallRecovery } from "../../src/application/useWalletCallRecovery";
import {
  assetPortfolioTokenDefinition,
  formatAssetAmount,
  type AssetPortfolioSnapshot,
} from "../../src/application/assetPortfolio";
import { useAssetPortfolio } from "../../src/application/useAssetPortfolio";
import { useAssetPortfolioPrices } from "../../src/application/useAssetPortfolioPrices";
import { useVaultLifecycle } from "../../src/application/useVaultLifecycle";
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
import type { Eip155ChainId, EvmChainConfig } from "../../src/domain/chain";
import type { BalancePrivacyScope } from "../../src/domain/balancePrivacy";
import type { WalletConnectSessionView } from "../../src/adapters/walletConnect/client";
import {
  createReceivePaymentUri,
  parseNativeReceiveAmount,
} from "../../src/domain/receiveEip681";
import { supportedSessionMethods } from "../../src/domain/walletConnect";
import { WrenBackground } from "../../src/components/WrenBackground";
import { WrenButton } from "../../src/components/WrenButton";
import { WrenEmptyState } from "../../src/components/WrenEmptyState";
import { WrenIcon, type WrenIconName } from "../../src/components/WrenIcon";
import { WrenInput } from "../../src/components/WrenInput";
import { WrenStateView } from "../../src/components/WrenStateView";
import { useSingleAction } from "../../src/components/useSingleAction";
import { useSingleNavigation } from "../../src/components/useSingleNavigation";
import { WrenQrCode } from "../../src/components/WrenQrCode";
import { WrenSheet } from "../../src/components/WrenSheet";
import {
  AssetMark,
  assetChainColorFor,
} from "../../src/components/assets/AssetMark";
import { useBalancePrivacyPresentation } from "../../src/components/assets/useBalancePrivacyPresentation";
import { WalletConnectQrScanner } from "../../src/components/walletConnect";
import {
  presentWalletConnectProposal,
  presentWalletConnectRequester,
  formatWalletConnectSessionExpiry,
  presentWalletConnectSessionPermissions,
} from "../../src/components/walletConnect/sessionPresentation";
import {
  grantedWalletConnectValues,
  presentWalletConnectMethods,
  ungrantedWalletConnectValues,
} from "../../src/components/walletConnect/proposalPresentation";
import {
  wrenColors,
  wrenFonts,
  wrenRadii,
  wrenShadows,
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
  | "receive"
  | "chain-switch"
  | "wallet-call-status"
  | "walletconnect"
  | null;
type BalanceDisplayUnit = "fiat" | "native";
type WalletConnectPairingMode = "scanner" | "paste" | "waiting";
type ReceiveAmountState = Readonly<{
  amount: bigint | undefined;
  error?: string;
}>;

const emptyAccountsImage =
  require("../../assets/ui/empty-accounts-v2.png") as number;
const EMPTY_PORTFOLIO_TOKENS = Object.freeze(
  [],
) as AssetPortfolioSnapshot["tokens"];
const MAX_WALLET_ASSET_PREVIEW = 7;

type WalletAssetInventoryItem =
  | Readonly<{
      assetId: string;
      balanceBaseUnits: bigint | undefined;
      decimals: number;
      kind: "native";
      totalUsdMicros: bigint | undefined;
    }>
  | Readonly<{
      assetId: string;
      balanceBaseUnits: bigint | undefined;
      decimals: number;
      kind: "token";
      token: AssetPortfolioSnapshot["tokens"][number];
      totalUsdMicros: bigint | undefined;
    }>;

const compareNormalizedAmounts = (
  leftBaseUnits: bigint | undefined,
  leftDecimals: number,
  rightBaseUnits: bigint | undefined,
  rightDecimals: number,
) => {
  const left = leftBaseUnits ?? 0n;
  const right = rightBaseUnits ?? 0n;
  const difference = leftDecimals - rightDecimals;
  const normalizedLeft =
    difference < 0 ? left * 10n ** BigInt(-difference) : left;
  const normalizedRight =
    difference > 0 ? right * 10n ** BigInt(difference) : right;
  return normalizedLeft > normalizedRight
    ? -1
    : normalizedLeft < normalizedRight
      ? 1
      : 0;
};

const compareWalletAssetInventory = (
  left: WalletAssetInventoryItem,
  right: WalletAssetInventoryItem,
) => {
  const leftUsd = left.totalUsdMicros ?? 0n;
  const rightUsd = right.totalUsdMicros ?? 0n;
  if (leftUsd > rightUsd) return -1;
  if (leftUsd < rightUsd) return 1;
  const amountOrder = compareNormalizedAmounts(
    left.balanceBaseUnits,
    left.decimals,
    right.balanceBaseUnits,
    right.decimals,
  );
  return amountOrder || left.assetId.localeCompare(right.assetId);
};

const priceChangeColor = (basisPoints: bigint | null | undefined) =>
  basisPoints === undefined || basisPoints === null || basisPoints === 0n
    ? wrenColors.textSecondary
    : basisPoints > 0n
      ? wrenColors.success
      : wrenColors.danger;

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
  const { fontScale, width } = useWindowDimensions();
  const routeParams = useLocalSearchParams<{
    sheet?: string | string[];
    origin?: string | string[];
    chainId?: string | string[];
  }>();
  const sheet =
    typeof routeParams.sheet === "string" ? routeParams.sheet : undefined;
  const origin =
    typeof routeParams.origin === "string" ? routeParams.origin : undefined;
  const requestedReceiveChainId =
    typeof routeParams.chainId === "string" ? routeParams.chainId : undefined;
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
  const [shareError, setShareError] = useState<string>();
  const [receiveAmount, setReceiveAmount] = useState("");
  const [receiveAmountOpen, setReceiveAmountOpen] = useState(false);
  const [balanceDisplayUnit, setBalanceDisplayUnit] =
    useState<BalanceDisplayUnit>("fiat");
  const [walletRefreshing, setWalletRefreshing] = useState(false);
  const pullRefreshSawLoading = useRef(false);
  const [activeSheet, setActiveSheet] = useState<HomeSheet>(null);
  const [currentTimeSeconds, setCurrentTimeSeconds] = useState(() =>
    Math.floor(Date.now() / 1_000),
  );
  const sheetLauncher = useRef<number | null>(null);
  const pendingSheetFocusRestore = useRef<number | null>(null);
  const focusRestoreTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copyFeedbackTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const accountSheetLauncher = useRef<React.ElementRef<typeof Pressable>>(null);
  const requestSheetLauncher = useRef<React.ElementRef<typeof Pressable>>(null);
  const receiveSheetLauncher = useRef<React.ElementRef<typeof Pressable>>(null);
  const networkSheetLauncher = useRef<React.ElementRef<typeof Pressable>>(null);
  const connectSheetLauncher = useRef<React.ElementRef<typeof Pressable>>(null);
  const vault = useVaultLifecycle(database);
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
      if (nextState !== "active") setPairingUri("");
      else if (pendingSheetFocusRestore.current !== null) {
        const launcher = pendingSheetFocusRestore.current;
        pendingSheetFocusRestore.current = null;
        restoreSheetFocus(launcher);
      }
    });
    return () => subscription.remove();
  }, [restoreSheetFocus]);
  const supportedChains = useMemo(
    () =>
      chainSnapshot?.chains
        .filter((chain) => chain.enabled)
        .map((chain) => chain.id) ?? ["eip155:1"],
    [chainSnapshot],
  );
  const vaultReady = vault.phase === "ready";
  const qualificationBuild =
    vaultReady && vault.status.qualificationBuild === true;
  const canSignPersonalMessage =
    vaultReady && vault.status.canSignPersonalMessage === true;
  const canSignEip712V4 = vaultReady && vault.status.canSignEip712V4 === true;
  const canSignNativeTransfer =
    vaultReady && vault.status.canSignNativeTransfer === true;
  const canSignContractCall =
    vaultReady && vault.status.canSignContractCall === true;
  const canExecuteWalletCalls =
    vaultReady && vault.status.canExecuteWalletCalls === true;
  const walletConnectQualification = useMemo(
    () =>
      vaultReady
        ? {
            database,
            qualificationBuild,
            canSignPersonalMessage,
            canSignEip712V4,
            canSignNativeTransfer,
            canSignContractCall,
            canExecuteWalletCalls,
            canManageWalletChains:
              qualificationBuild &&
              (canSignNativeTransfer || canSignContractCall),
          }
        : undefined,
    [
      canExecuteWalletCalls,
      canSignContractCall,
      canSignEip712V4,
      canSignNativeTransfer,
      canSignPersonalMessage,
      database,
      qualificationBuild,
      vaultReady,
    ],
  );
  const walletConnect = useWalletConnect(
    activeAccount,
    accountRegistry.phase === "ready" && chainStateReady,
    supportedChains,
    walletConnectQualification,
  );
  const walletCallStatus = walletConnect.state.walletCallStatus;
  const chainSwitchRequest = walletConnect.state.chainSwitch;
  useFocusEffect(
    useCallback(() => {
      setRouteFocused(true);
      if (
        !walletCallStatus &&
        (sheet === "accounts" ||
          sheet === "connections" ||
          sheet === "receive" ||
          sheet === "walletconnect")
      ) {
        setActiveSheet(sheet);
      }
      return () => setRouteFocused(false);
    }, [sheet, walletCallStatus]),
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

  const approveProposal = async () => {
    try {
      await walletConnect.approveProposal();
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

  const confirmDisconnectAllSessions = () => {
    if (walletConnect.busy || walletConnect.state.sessions === 0) return;
    systemActionFlight.run(() =>
      Alert.alert(
        "Disconnect all apps?",
        "Every WalletConnect session for this account will be disconnected.",
        [
          {
            onPress: systemActionFlight.release,
            style: "cancel",
            text: "Cancel",
          },
          {
            onPress: () => {
              systemActionFlight.release();
              void disconnectAllSessions();
            },
            style: "destructive",
            text: "Disconnect all",
          },
        ],
        { onDismiss: systemActionFlight.release },
      ),
    );
  };

  const confirmDisconnectSession = (
    id: string,
    name: string,
    origin: string,
  ) => {
    if (walletConnect.busy) return;
    const requester = presentWalletConnectRequester({
      label: name,
      url: origin,
    });
    systemActionFlight.run(() =>
      Alert.alert(
        `Disconnect ${requester.label}?`,
        requester.url
          ? `This ends the WalletConnect session for ${requester.url}.`
          : "This disconnects this WalletConnect session.",
        [
          {
            onPress: systemActionFlight.release,
            style: "cancel",
            text: "Cancel",
          },
          {
            onPress: () => {
              systemActionFlight.release();
              void disconnectSession(id);
            },
            style: "destructive",
            text: "Disconnect",
          },
        ],
        { onDismiss: systemActionFlight.release },
      ),
    );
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
  const proposalExpired = proposal
    ? proposal.expiresAt <= currentTimeSeconds
    : false;
  const canApprove =
    !walletConnect.busy &&
    proposal?.compatibleWithCurrentCapabilities === true &&
    !proposal.flaggedAsScam &&
    proposal.verification !== "INVALID" &&
    !proposalExpired &&
    Boolean(activeAccount);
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
  const walletConnectSupportedMethods = activeAccount
    ? supportedSessionMethods(
        activeAccount,
        vault.phase === "ready" && vault.status.canSignPersonalMessage === true,
        vault.phase === "ready" && vault.status.canSignEip712V4 === true,
        vault.phase === "ready" &&
          vault.status.qualificationBuild === true &&
          vault.status.canExecuteWalletCalls === true,
        vault.phase === "ready" &&
          vault.status.qualificationBuild === true &&
          (vault.status.canSignNativeTransfer === true ||
            vault.status.canSignContractCall === true),
        false,
      )
    : [];
  const walletConnectGrantedMethods = proposal
    ? grantedWalletConnectValues(
        proposal.requestedMethods,
        walletConnectSupportedMethods,
      )
    : [];
  const walletConnectNotGrantedMethods = proposal
    ? ungrantedWalletConnectValues(
        proposal.requestedMethods,
        walletConnectSupportedMethods,
      )
    : [];
  const walletConnectNotGrantedChains = proposal
    ? ungrantedWalletConnectValues(proposal.requestedChains, supportedChains)
    : [];
  const presentProposalChains = (chains: readonly string[]) =>
    chains
      .map((chainId) => {
        const chain = chainSnapshot?.chains.find(
          (candidate) => candidate.id === chainId,
        );
        return chain ? networkPresentationName(chain.id, chain.name) : chainId;
      })
      .join(", ") || "None";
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
  useEffect(() => {
    if (!walletRefreshing) return;
    const loading =
      assetPortfolio.phase === "loading" ||
      assetPortfolioPrices.phase === "loading";
    if (loading) {
      pullRefreshSawLoading.current = true;
    } else if (pullRefreshSawLoading.current) {
      pullRefreshSawLoading.current = false;
      setWalletRefreshing(false);
    }
  }, [assetPortfolio.phase, assetPortfolioPrices.phase, walletRefreshing]);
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
    readonly WalletAssetInventoryItem[]
  >(() => {
    const chain = chainSnapshot?.selected;
    if (!activeAccount || !chain) return [];
    const nativeItem: WalletAssetInventoryItem = {
      assetId: `${chain.id}/native`,
      balanceBaseUnits: nativeBalanceSnapshot?.baseUnits,
      decimals: chain.nativeCurrency.decimals,
      kind: "native",
      totalUsdMicros: nativePricePresentation?.totalUsdMicros,
    };
    const tokenItems: WalletAssetInventoryItem[] = visibleTokens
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
    return [nativeItem, ...tokenItems].sort(compareWalletAssetInventory);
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
  const receiveChain =
    chainSnapshot?.chains.find(
      (chain) => chain.enabled && chain.id === requestedReceiveChainId,
    ) ?? chainSnapshot?.selected;
  const receiveNetworkName = receiveChain
    ? networkPresentationName(receiveChain.id, receiveChain.name)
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
  const receiveAmountState = useMemo<ReceiveAmountState>(() => {
    const decimals = receiveChain?.nativeCurrency.decimals;
    if (decimals === undefined) return Object.freeze({ amount: undefined });
    try {
      return Object.freeze({
        amount: parseNativeReceiveAmount(receiveAmount, decimals),
      });
    } catch {
      return Object.freeze({
        amount: undefined,
        error: "Enter a valid native amount or leave it blank.",
      });
    }
  }, [receiveAmount, receiveChain?.nativeCurrency.decimals]);
  const receivePaymentUri = useMemo(() => {
    if (!displayAccount || !receiveChain) return undefined;
    try {
      return createReceivePaymentUri(
        displayAccount.address,
        receiveChain.id,
        receiveAmountState.amount,
      );
    } catch {
      return undefined;
    }
  }, [displayAccount, receiveAmountState.amount, receiveChain]);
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
  const shareDisplayAddress = () => {
    if (!displayAccount) return;
    systemActionFlight.run(async () => {
      setShareError(undefined);
      try {
        await Share.share({
          message: displayAccount.address,
          title: "Receive with Wren",
        });
      } catch {
        setShareError(
          "The share menu could not be opened. You can still copy the address.",
        );
      }
    });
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
    setReceiveAmount("");
    setReceiveAmountOpen(false);
    setShareError(undefined);
    setPairingMode("scanner");
    setActiveSheet(null);
    if (
      (sheet === "accounts" || sheet === "receive") &&
      (origin === "assets" || origin === "earn")
    ) {
      if (router.canGoBack()) router.back();
      else router.replace(origin === "assets" ? "/assets" : "/earn");
      return;
    }
    if (sheet) router.setParams({ chainId: "", origin: "", sheet: "" });
    const launcher = sheetLauncher.current;
    sheetLauncher.current = null;
    restoreSheetFocus(launcher);
  };

  return (
    <WrenBackground variant="account">
      <SafeAreaView style={styles.safeArea}>
        <KeyboardAvoidingView
          behavior={Platform.OS === "ios" ? "padding" : undefined}
          style={styles.keyboard}
        >
          <ScrollView
            contentContainerStyle={[
              styles.content,
              displayAccount && styles.contentWithAccount,
            ]}
            keyboardShouldPersistTaps="handled"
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
            showsVerticalScrollIndicator={false}
          >
            {displayAccount ? (
              <View style={styles.walletHeader}>
                <Pressable
                  ref={accountSheetLauncher}
                  accessibilityHint="Open the primary account overview"
                  accessibilityLabel={`${displayAccountName}, ${displayAccount.address}`}
                  accessibilityRole="button"
                  onPress={() =>
                    openSheet("accounts", accountSheetLauncher.current)
                  }
                  style={({ pressed }) => [
                    styles.accountTrigger,
                    pressed && styles.rowPressed,
                  ]}
                >
                  <View style={styles.accountMark}>
                    <WrenIcon
                      color={wrenColors.gold}
                      name={
                        displayAccount.type === "watch" ? "account" : "wallet"
                      }
                      size={18}
                    />
                  </View>
                  <View style={styles.accountIdentity}>
                    <Text
                      numberOfLines={
                        fontScale >= wrenTextScale.extraLarge ? 2 : 1
                      }
                      style={styles.accountName}
                    >
                      {displayAccountName}
                    </Text>
                    <Pressable
                      accessibilityHint="Copies the full account address"
                      accessibilityLabel={
                        addressCopied
                          ? "Address copied"
                          : `Copy account address ${displayAccount.address}`
                      }
                      accessibilityRole="button"
                      hitSlop={12}
                      onPress={(event) => {
                        event.stopPropagation();
                        void copyDisplayAddress();
                      }}
                      style={({ pressed }) => [
                        styles.accountAddressAction,
                        pressed && styles.addressPressed,
                      ]}
                    >
                      <Text numberOfLines={1} style={styles.accountAddress}>
                        {compactAddress(
                          displayAccount.address,
                          fontScale >= wrenTextScale.extraLarge,
                        )}
                      </Text>
                      <WrenIcon
                        color={wrenColors.textMuted}
                        name={addressCopied ? "verified" : "copy"}
                        size={14}
                      />
                    </Pressable>
                  </View>
                </Pressable>
                <View style={styles.headerActions}>
                  <Pressable
                    ref={networkSheetLauncher}
                    accessibilityHint="Choose the wallet network"
                    accessibilityRole="button"
                    hitSlop={4}
                    onPress={() =>
                      openSheet("network", networkSheetLauncher.current)
                    }
                    style={({ pressed }) => [
                      styles.networkPill,
                      pressed && styles.rowPressed,
                    ]}
                  >
                    <View style={styles.networkPillContent}>
                      <View
                        accessibilityElementsHidden
                        style={[
                          styles.networkIndicator,
                          { backgroundColor: selectedChainColor },
                        ]}
                      />
                      <Text numberOfLines={1} style={styles.networkPillText}>
                        {selectedNetworkName}
                      </Text>
                      <WrenIcon
                        color={wrenColors.textMuted}
                        name="chevron-down"
                        size={14}
                      />
                    </View>
                  </Pressable>
                </View>
              </View>
            ) : null}

            {recoverableVaultIds.length > 0 ? (
              <View style={styles.backupBanner}>
                <View style={styles.bannerIcon}>
                  <WrenIcon color={wrenColors.warning} name="alert" size={20} />
                </View>
                <View style={styles.bannerCopy}>
                  <Text
                    accessibilityLiveRegion="assertive"
                    accessibilityRole="alert"
                    style={styles.backupTitle}
                  >
                    Finish wallet setup
                  </Text>
                  <Text style={styles.backupBody}>
                    Wren didn’t finish securing{" "}
                    {recoverableVaultIds.length === 1
                      ? "this wallet"
                      : `${recoverableVaultIds.length} wallets`}
                    . Continue setup—it picks up where it stopped.
                  </Text>
                  {recoveryError ? (
                    <Text accessibilityRole="alert" style={styles.error}>
                      {recoveryError}
                    </Text>
                  ) : null}
                </View>
                <Pressable
                  accessibilityLabel="Continue wallet setup"
                  accessibilityRole="button"
                  accessibilityState={{ busy: recoveryInProgress }}
                  disabled={recoveryInProgress}
                  onPress={recoverNextWallet}
                  style={({ pressed }) => [
                    styles.bannerButton,
                    recoveryInProgress && styles.disabled,
                    pressed && !recoveryInProgress && styles.pressed,
                  ]}
                >
                  <Text style={styles.bannerButtonText}>
                    {recoveryInProgress ? "Continuing…" : "Continue setup"}
                  </Text>
                </Pressable>
              </View>
            ) : null}

            {pendingBackupVaultIds.length > 0 ? (
              <View style={styles.backupBanner}>
                <View style={styles.bannerIcon}>
                  <WrenIcon color={wrenColors.warning} name="alert" size={20} />
                </View>
                <View style={styles.bannerCopy}>
                  <Text
                    accessibilityLiveRegion="assertive"
                    accessibilityRole="alert"
                    style={styles.backupTitle}
                  >
                    Back up your wallet
                  </Text>
                  <Text style={styles.backupBody}>
                    {pendingBackupVaultIds.length === 1
                      ? "Your recovery phrase backup is not verified. Without it, you can’t restore this wallet if this device is lost."
                      : `${pendingBackupVaultIds.length} recovery phrase backups are not verified. Without them, you can’t restore these wallets if this device is lost.`}
                  </Text>
                  {backupError ? (
                    <Text accessibilityRole="alert" style={styles.error}>
                      {backupError}
                    </Text>
                  ) : null}
                </View>
                <Pressable
                  accessibilityLabel="Verify recovery phrase backup"
                  accessibilityRole="button"
                  accessibilityState={{ busy: backupInProgress }}
                  disabled={backupInProgress}
                  onPress={backUpNextWallet}
                  style={({ pressed }) => [
                    styles.bannerButton,
                    backupInProgress && styles.disabled,
                    pressed && !backupInProgress && styles.pressed,
                  ]}
                >
                  <Text style={styles.bannerButtonText}>
                    {backupInProgress ? "Verifying…" : "Verify"}
                  </Text>
                </Pressable>
              </View>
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
                    numberOfLines={
                      fontScale >= wrenTextScale.extraLarge ? 2 : 1
                    }
                    style={styles.requestBody}
                  >
                    {proposal.name}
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
                title={
                  chainLoadError ? "Networks unavailable" : "Loading network"
                }
              />
            ) : displayAccount ? (
              <>
                <View style={styles.totalBalance}>
                  <View
                    style={[
                      styles.totalBalanceHeading,
                      fontScale >= wrenTextScale.extraLarge &&
                        styles.totalBalanceHeadingLarge,
                    ]}
                  >
                    <Text style={styles.totalBalanceLabel}>TOTAL BALANCE</Text>
                    <Pressable
                      accessibilityHint={
                        balancesVisible
                          ? "Hide balance amounts"
                          : "Show balance amounts"
                      }
                      accessibilityLabel={
                        balancesVisible ? "Hide balances" : "Show balances"
                      }
                      accessibilityRole="button"
                      accessibilityState={{ disabled: privacy.saving }}
                      disabled={privacy.saving}
                      hitSlop={12}
                      onPress={() =>
                        void privacy.setGlobalHidden(balancesVisible)
                      }
                      style={({ pressed }) => [
                        styles.visibilityButton,
                        pressed && styles.rowPressed,
                      ]}
                    >
                      <WrenIcon
                        color={wrenColors.textMuted}
                        name={balancesVisible ? "eye" : "eye-off"}
                        size={16}
                      />
                    </Pressable>
                  </View>
                  {privacy.error ? (
                    <Text accessibilityRole="alert" style={styles.walletError}>
                      {privacy.error}
                    </Text>
                  ) : null}
                  <Pressable
                    accessibilityHint={`Switch between US dollars and ${nativeCurrencySymbol}`}
                    accessibilityLabel={
                      balancesVisible
                        ? `Total balance ${totalBalanceText}. Showing ${balanceDisplayUnit === "fiat" ? "US dollars" : nativeCurrencySymbol}`
                        : "Total balance hidden"
                    }
                    accessibilityRole="button"
                    onPress={() =>
                      setBalanceDisplayUnit((unit) =>
                        unit === "fiat" ? "native" : "fiat",
                      )
                    }
                    style={({ pressed }) => [
                      styles.totalBalanceValueButton,
                      pressed && styles.totalBalanceValuePressed,
                    ]}
                  >
                    <Text
                      adjustsFontSizeToFit
                      maxFontSizeMultiplier={1.4}
                      minimumFontScale={0.75}
                      numberOfLines={1}
                      style={[
                        styles.totalBalanceValue,
                        nativeBalancePhase === "error" &&
                          balanceDisplayUnit === "native" &&
                          styles.balanceError,
                      ]}
                    >
                      {balancesVisible ? totalBalanceText : "••••"}
                    </Text>
                  </Pressable>
                </View>

                <View
                  accessibilityLabel="Wallet shortcuts"
                  style={[
                    styles.quickActions,
                    fontScale >= wrenTextScale.extraLarge &&
                      styles.quickActionsLarge,
                  ]}
                >
                  <QuickAction
                    accessibilityHint="Requires an unlocked local signing wallet"
                    disabled={!canSend}
                    icon="send"
                    label="Send"
                    onPress={() => navigateOnce("/send")}
                    wide={fontScale >= wrenTextScale.extraLarge}
                  />
                  <QuickAction
                    ref={receiveSheetLauncher}
                    icon="receive"
                    label="Receive"
                    onPress={() =>
                      openSheet("receive", receiveSheetLauncher.current)
                    }
                    wide={fontScale >= wrenTextScale.extraLarge}
                  />
                  <QuickAction
                    icon="earn"
                    label="Earn"
                    onPress={() => navigateOnce("/earn")}
                    wide={fontScale >= wrenTextScale.extraLarge}
                  />
                  <QuickAction
                    ref={connectSheetLauncher}
                    disabled={!activeAccount}
                    icon="qr"
                    label="Connect"
                    onPress={() =>
                      openSheet("walletconnect", connectSheetLauncher.current)
                    }
                    wide={fontScale >= wrenTextScale.extraLarge}
                  />
                </View>

                <View style={styles.balanceModule}>
                  <View style={styles.sectionHeader}>
                    <View style={styles.sectionIdentity}>
                      <WrenIcon
                        color={wrenColors.textTertiary}
                        name="tokens"
                        size={16}
                      />
                      <Text style={styles.sectionHeading}>Assets</Text>
                    </View>
                    <Pressable
                      accessibilityLabel={`View all ${walletAssetInventory.length} assets`}
                      accessibilityHint="View and manage the complete asset list"
                      accessibilityRole="button"
                      onPress={() => navigateOnce("/assets")}
                      style={({ pressed }) => [
                        styles.sectionActionButton,
                        pressed && styles.rowPressed,
                      ]}
                    >
                      <Text style={styles.sectionAction}>
                        {walletAssetInventory.length} assets
                      </Text>
                    </Pressable>
                  </View>
                  {(assetPortfolio.phase === "ready" &&
                    assetPortfolio.cached) ||
                  ((assetPortfolioPrices.phase === "ready" ||
                    assetPortfolioPrices.phase === "loading") &&
                    assetPortfolioPrices.cached) ? (
                    <Text
                      accessibilityLiveRegion="polite"
                      style={styles.cachedEvidence}
                    >
                      Showing last known balances while Wren refreshes.
                    </Text>
                  ) : null}
                  {walletAssetPreview.map((item) => {
                    if (item.kind === "native") {
                      return (
                        <WalletAssetPreviewRow
                          amount={nativeBalanceText}
                          chainColor={selectedChainColor}
                          chainId={chainSnapshot?.selected.id ?? "eip155:1"}
                          error={nativeBalancePhase === "error"}
                          hidden={!balancesVisible}
                          key={item.assetId}
                          name={
                            chainSnapshot?.selected.nativeCurrency.name ??
                            "Ethereum"
                          }
                          native
                          network={selectedNetworkName}
                          onPress={() => navigateOnce("/assets")}
                          presentation={nativePricePresentation}
                          quoteLoading={requestedPriceAssetIds.has(
                            item.assetId,
                          )}
                          symbol={
                            chainSnapshot?.selected.nativeCurrency.symbol ??
                            "ETH"
                          }
                        />
                      );
                    }
                    const { balance } = item.token;
                    const definition = assetPortfolioTokenDefinition(
                      item.token,
                    );
                    return (
                      <WalletAssetPreviewRow
                        amount={
                          balance.phase === "ready"
                            ? formatAssetAmount(
                                balance.snapshot.baseUnits,
                                definition.decimals,
                                definition.symbol,
                                4,
                              )
                            : "Unavailable"
                        }
                        chainColor={selectedChainColor}
                        chainId={definition.chainId}
                        contractAddress={definition.contractAddress}
                        error={balance.phase !== "ready"}
                        hidden={!balancesVisible}
                        key={item.assetId}
                        name={definition.name}
                        network={selectedNetworkName}
                        onPress={() =>
                          navigateOnce({
                            pathname: "/assets/[contractAddress]",
                            params: {
                              contractAddress: definition.contractAddress,
                              chainId: definition.chainId,
                            },
                          })
                        }
                        presentation={tokenPricePresentations.get(
                          definition.assetId,
                        )}
                        quoteLoading={requestedPriceAssetIds.has(item.assetId)}
                        symbol={definition.symbol}
                      />
                    );
                  })}
                  {portfolioValuation.hasUnpriced ? (
                    <Text style={styles.assetValuationNote}>
                      Some assets do not have a current price.
                    </Text>
                  ) : null}
                </View>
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
          </ScrollView>

          <WrenSheet
            {...(activeSheet === "wallet-call-status" && walletCallStatusMessage
              ? {
                  announcement: `${walletCallStatusCopy(walletCallStatus?.status ?? 0).title}. ${walletCallStatusMessage}`,
                }
              : activeSheet === "chain-switch" && chainSwitchRequest
                ? {
                    announcement: `Network change request from ${chainSwitchRequest.requester.label}. Review before changing Wren everywhere.`,
                  }
                : {})}
            dismissDisabled={
              walletConnect.busy &&
              (activeSheet === "connections" || activeSheet === "walletconnect")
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
                : activeSheet === "receive"
                  ? "Receive"
                  : activeSheet === "network"
                    ? "Choose network"
                    : activeSheet === "wallet-call-status"
                      ? "Request status"
                      : activeSheet === "chain-switch"
                        ? "Switch network"
                        : proposal && activeSheet === "connections"
                          ? "Connection request"
                          : activeSheet === "connections"
                            ? "Connected apps"
                            : "WalletConnect"
            }
            visible={activeSheet !== null}
          >
            {activeSheet === "wallet-call-status" && walletCallStatus ? (
              <WrenStateView
                kind={walletCallStatus.status >= 400 ? "error" : "empty"}
                message={walletCallStatusMessage ?? "Status is unavailable."}
                title={walletCallStatusCopy(walletCallStatus.status).title}
              />
            ) : activeSheet === "chain-switch" && chainSwitchRequest ? (
              <View>
                <Text style={styles.sheetBody}>
                  {chainSwitchRequest.requester.label} wants to use{" "}
                  {chainSwitchRequest.chainName} ({chainSwitchRequest.chainId}).
                  This changes Wren&apos;s active network everywhere.
                </Text>
                <View style={styles.sheetActions}>
                  <WrenButton
                    label="Cancel"
                    onPress={() => {
                      walletConnect.resolveChainSwitch(false);
                      setActiveSheet(null);
                    }}
                    variant="secondary"
                  />
                  <WrenButton
                    label="Switch network"
                    onPress={() => {
                      walletConnect.resolveChainSwitch(true);
                      setActiveSheet(null);
                    }}
                  />
                </View>
              </View>
            ) : activeSheet === "accounts" ? (
              <>
                {!accountRegistryReady ? (
                  <Text
                    accessibilityLiveRegion="polite"
                    style={styles.sheetBody}
                  >
                    Loading saved accounts…
                  </Text>
                ) : accountRegistryFailed ? (
                  <Text accessibilityRole="alert" style={styles.error}>
                    Some saved accounts could not be loaded. Empty results may
                    be incomplete.
                  </Text>
                ) : null}
                {walletConnect.state.sessions > 0 ? (
                  <Text style={styles.sheetBody}>
                    Switching accounts disconnects{" "}
                    {walletConnect.state.sessions} connected{" "}
                    {walletConnect.state.sessions === 1 ? "app" : "apps"}.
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
                        <Pressable
                          accessibilityLabel={`${label}, address ${account.address}${selected ? ", selected" : ""}`}
                          accessibilityRole="radio"
                          accessibilityState={{
                            busy: selectingAccountId === account.id,
                            checked: selected,
                            disabled: busy,
                          }}
                          disabled={busy}
                          key={account.id}
                          onPress={() => void chooseAccount(account.id)}
                          style={({ pressed }) => [
                            styles.sheetAccountRow,
                            pressed && !busy && styles.rowPressed,
                          ]}
                        >
                          <View style={styles.sheetAccountMark}>
                            <WrenIcon
                              color={wrenColors.gold}
                              name={
                                account.type === "watch" ? "account" : "wallet"
                              }
                              size={18}
                            />
                          </View>
                          <View style={styles.sheetRowCopy}>
                            <Text style={styles.sheetRowTitle}>{label}</Text>
                            <Text style={styles.sheetMono}>
                              {compactAddress(account.address)}
                            </Text>
                          </View>
                          {selected ? (
                            <Text style={styles.activeTag}>Selected</Text>
                          ) : null}
                        </Pressable>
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
                        const name = networkPresentationName(
                          chain.id,
                          chain.name,
                        );
                        return (
                          <Pressable
                            accessibilityLabel={`${name}${selected ? ", selected" : ""}`}
                            accessibilityRole="radio"
                            accessibilityState={{
                              busy: selectingChainId === chain.id,
                              checked: selected,
                              disabled: busy,
                            }}
                            disabled={busy}
                            key={chain.id}
                            onPress={() => void chooseNetwork(chain.id)}
                            style={({ pressed }) => [
                              styles.sheetAccountRow,
                              pressed && !busy && styles.rowPressed,
                            ]}
                          >
                            <View style={styles.networkChoiceMark}>
                              <View
                                style={[
                                  styles.networkChoiceIndicator,
                                  {
                                    backgroundColor: assetChainColorFor(
                                      chain.id,
                                    ),
                                  },
                                ]}
                              />
                            </View>
                            <View style={styles.sheetRowCopy}>
                              <Text style={styles.sheetRowTitle}>{name}</Text>
                              <Text style={styles.sheetMono}>{chain.id}</Text>
                            </View>
                            {selected ? (
                              <Text style={styles.activeTag}>Selected</Text>
                            ) : null}
                          </Pressable>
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
                      chainLoadError
                        ? "Networks unavailable"
                        : "Loading networks"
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
            ) : activeSheet === "receive" && displayAccount ? (
              <>
                {receivePaymentUri ? (
                  <View style={styles.receiveQrFrame}>
                    <WrenQrCode
                      label={`Receive QR code for ${displayAccount.address} on ${receiveNetworkName}`}
                      size={Math.min(208, width - wrenSpace[12])}
                      value={receivePaymentUri}
                    />
                  </View>
                ) : null}
                <Text style={styles.receiveNetwork}>
                  Network · {receiveNetworkName}
                </Text>
                <Pressable
                  accessibilityHint="Copies the full account address"
                  accessibilityLabel={
                    addressCopied
                      ? "Address copied"
                      : `Copy account address ${displayAccount.address}`
                  }
                  accessibilityRole="button"
                  onPress={() => void copyDisplayAddress()}
                  style={({ pressed }) => [
                    styles.receiveAddress,
                    pressed && styles.addressPressed,
                  ]}
                >
                  <Text selectable style={styles.receiveAddressText}>
                    {displayAccount.address}
                  </Text>
                  <WrenIcon
                    color={wrenColors.gold}
                    name={addressCopied ? "verified" : "copy"}
                    size={18}
                  />
                </Pressable>
                <Text
                  accessibilityLiveRegion="polite"
                  style={styles.copyStatus}
                >
                  {addressCopied ? "Address copied" : "Tap the address to copy"}
                </Text>
                <WrenButton
                  label="Share address"
                  onPress={shareDisplayAddress}
                  variant="secondary"
                />
                {shareError ? (
                  <Text accessibilityRole="alert" style={styles.error}>
                    {shareError}
                  </Text>
                ) : null}
                {receiveAmountOpen ? (
                  <>
                    <WrenInput
                      accessibilityHint="This amount is included in the payment request. The sender can change or remove it."
                      autoCapitalize="none"
                      autoCorrect={false}
                      {...(receiveAmountState.error === undefined
                        ? {}
                        : { error: receiveAmountState.error })}
                      label={`Requested amount (${chainSnapshot?.selected.nativeCurrency.symbol ?? "native"})`}
                      keyboardType="decimal-pad"
                      onChangeText={setReceiveAmount}
                      placeholder="0.00"
                      supportingText="The sender can change or remove this amount."
                      valueRole="technical"
                      value={receiveAmount}
                    />
                    <WrenButton
                      label="Remove requested amount"
                      onPress={() => {
                        setReceiveAmount("");
                        setReceiveAmountOpen(false);
                      }}
                      variant="secondary"
                    />
                  </>
                ) : (
                  <WrenButton
                    label="Request an amount"
                    onPress={() => setReceiveAmountOpen(true)}
                    variant="secondary"
                  />
                )}
                <Text style={styles.receiveNote}>
                  Only send{" "}
                  {chainSnapshot?.selected.nativeCurrency.symbol ??
                    "the native currency"}{" "}
                  on {selectedNetworkName} to this address.
                </Text>
                {!receivePaymentUri ? (
                  <Text accessibilityRole="alert" style={styles.error}>
                    Wren could not load the selected network. You can still copy
                    the address.
                  </Text>
                ) : null}
              </>
            ) : activeSheet === "receive" ? (
              <WrenStateView
                kind="error"
                message="Wren could not load your account or selected network."
                title="Receive unavailable"
              />
            ) : activeSheet === "connections" ? (
              proposal ? (
                <>
                  <View style={styles.proposalIdentity}>
                    <View style={styles.proposalMark}>
                      <WrenIcon color={wrenColors.info} name="link" size={22} />
                    </View>
                    <View style={styles.sheetRowCopy}>
                      <Text style={styles.proposalName}>
                        {proposalPresentation?.label ?? "Unknown app"}
                      </Text>
                      {proposalPresentation?.url ? (
                        <Text selectable style={styles.proposalUrl}>
                          {proposalPresentation.url}
                        </Text>
                      ) : null}
                    </View>
                  </View>
                  {proposalPresentation?.description ? (
                    <Text style={styles.sheetBody}>
                      {proposalPresentation.description}
                    </Text>
                  ) : null}
                  <View style={styles.proposalFacts}>
                    <Text style={styles.factLabel}>Requested networks</Text>
                    <Text style={styles.factValue}>
                      {presentProposalChains(proposal.requestedChains)}
                    </Text>
                    <Text style={styles.factLabel}>Requested methods</Text>
                    <Text style={styles.factValue}>
                      {presentWalletConnectMethods(proposal.requestedMethods)}
                    </Text>
                    <Text style={styles.factLabel}>Wren will grant</Text>
                    <Text style={styles.factValue}>
                      {presentWalletConnectMethods(walletConnectGrantedMethods)}
                    </Text>
                    {walletConnectNotGrantedChains.length > 0 ||
                    walletConnectNotGrantedMethods.length > 0 ? (
                      <>
                        <Text style={styles.factLabel}>Not granted</Text>
                        <Text style={[styles.factValue, styles.warning]}>
                          {[
                            ...walletConnectNotGrantedChains,
                            ...walletConnectNotGrantedMethods,
                          ]
                            .map((value) =>
                              value.startsWith("eip155:")
                                ? presentProposalChains([value])
                                : presentWalletConnectMethods([value]),
                            )
                            .join(", ")}
                        </Text>
                      </>
                    ) : null}
                    <Text style={styles.factLabel}>Domain check</Text>
                    <Text
                      style={[
                        styles.factValue,
                        proposal.verification !== "VALID" && styles.warning,
                      ]}
                    >
                      {proposal.verification === "VALID"
                        ? "Domain checked"
                        : proposal.verification === "INVALID"
                          ? "Could not verify"
                          : "Could not verify"}
                    </Text>
                    <Text style={styles.factLabel}>Expires</Text>
                    <Text style={styles.factValue}>
                      {formatWalletConnectSessionExpiry(proposal.expiresAt)}
                    </Text>
                  </View>
                  <Text style={styles.sheetBody}>
                    Wren will still ask before every signature or transaction.
                  </Text>
                  {proposal.flaggedAsScam ? (
                    <Text style={styles.danger}>
                      WalletConnect flagged this domain as a scam. Connection is
                      blocked.
                    </Text>
                  ) : null}
                  {proposal.verification === "INVALID" ? (
                    <Text style={styles.danger}>
                      The request does not match the claimed domain. Connection
                      is blocked.
                    </Text>
                  ) : null}
                  {proposal.verification === "UNKNOWN" ? (
                    <Text style={styles.warning}>
                      WalletConnect could not verify this origin. Review the
                      full origin before connecting.
                    </Text>
                  ) : null}
                  {proposalExpired ? (
                    <Text style={styles.danger}>
                      This connection request expired. Reject it and scan a new
                      request.
                    </Text>
                  ) : null}
                  {!proposal.compatibleWithCurrentCapabilities ? (
                    <Text style={styles.warning}>
                      This request needs capabilities that are unavailable.
                    </Text>
                  ) : null}
                  <View style={styles.sheetActions}>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{
                        busy: walletConnect.busy,
                        disabled: walletConnect.busy,
                      }}
                      disabled={walletConnect.busy}
                      onPress={rejectProposal}
                      style={({ pressed }) => [
                        styles.secondaryButton,
                        walletConnect.busy && styles.disabled,
                        pressed && !walletConnect.busy && styles.pressed,
                      ]}
                    >
                      <Text style={styles.secondaryButtonText}>
                        {walletConnect.busy ? "Rejecting…" : "Reject"}
                      </Text>
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{
                        busy: walletConnect.busy,
                        disabled: !canApprove,
                      }}
                      disabled={!canApprove}
                      onPress={approveProposal}
                      style={({ pressed }) => [
                        styles.primaryButton,
                        styles.sheetActionButton,
                        !canApprove && styles.disabled,
                        pressed && canApprove && styles.pressed,
                      ]}
                    >
                      <Text style={styles.primaryButtonText}>
                        {walletConnect.busy ? "Connecting…" : "Connect"}
                      </Text>
                    </Pressable>
                  </View>
                  {walletConnect.state.message ? (
                    <Text accessibilityRole="alert" style={styles.error}>
                      {walletConnect.state.message}
                    </Text>
                  ) : null}
                </>
              ) : (
                <>
                  <View style={styles.connectionStatus}>
                    <View
                      style={[
                        styles.statusDot,
                        walletConnect.state.status === "ready"
                          ? styles.statusDotReady
                          : styles.statusDotMuted,
                      ]}
                    />
                    <Text style={styles.connectionStatusText}>
                      {walletConnect.state.status === "ready"
                        ? walletConnect.state.sessions === 0
                          ? "No connected apps"
                          : walletConnect.state.sessions +
                            (walletConnect.state.sessions === 1
                              ? " connected app"
                              : " connected apps")
                        : walletConnect.state.status === "starting"
                          ? "Starting WalletConnect…"
                          : walletConnect.state.status === "disabled"
                            ? "WalletConnect not configured"
                            : "WalletConnect unavailable"}
                    </Text>
                  </View>
                  {walletConnect.state.status === "disabled" ? (
                    <Text style={styles.sheetBody}>
                      WalletConnect is not configured in this build.
                    </Text>
                  ) : walletConnect.state.status === "starting" ? (
                    <Text style={styles.sheetBody}>
                      WalletConnect is starting.
                    </Text>
                  ) : walletConnect.state.status === "error" ? (
                    <>
                      <Text style={styles.sheetBody}>
                        Connected apps could not be loaded.
                      </Text>
                      <WrenButton
                        label="Try again"
                        onPress={walletConnect.retryStart}
                        variant="secondary"
                      />
                    </>
                  ) : walletConnect.state.sessions === 0 ? (
                    <>
                      <Text style={styles.sheetBody}>
                        Connect an app by scanning its WalletConnect QR code or
                        pasting its URI.
                      </Text>
                      <WrenButton
                        label="Connect an app"
                        onPress={() => {
                          setPairingMode("scanner");
                          setActiveSheet("walletconnect");
                        }}
                      />
                    </>
                  ) : null}
                  {walletConnect.state.sessions > 0 ? (
                    <View>
                      {walletConnect.state.sessionViews.map((session) => (
                        <SessionPermissionRow
                          configuredChains={chainSnapshot?.chains ?? []}
                          disconnectBusy={walletConnect.busy}
                          key={session.id}
                          onDisconnect={() =>
                            confirmDisconnectSession(
                              session.id,
                              session.name,
                              session.url,
                            )
                          }
                          session={session}
                        />
                      ))}
                      <Pressable
                        accessibilityHint="Shows a confirmation before disconnecting every app"
                        accessibilityRole="button"
                        accessibilityState={{
                          busy: walletConnect.busy,
                          disabled: walletConnect.busy,
                        }}
                        disabled={walletConnect.busy}
                        onPress={confirmDisconnectAllSessions}
                        style={({ pressed }) => [
                          styles.secondaryButton,
                          walletConnect.busy && styles.disabled,
                          pressed && !walletConnect.busy && styles.pressed,
                        ]}
                      >
                        <Text style={styles.secondaryButtonText}>
                          {walletConnect.busy
                            ? "Disconnecting…"
                            : "Disconnect all"}
                        </Text>
                      </Pressable>
                    </View>
                  ) : null}
                  {walletConnect.state.message ? (
                    <Text accessibilityRole="alert" style={styles.error}>
                      {walletConnect.state.message}
                    </Text>
                  ) : null}
                </>
              )
            ) : activeSheet === "walletconnect" ? (
              <>
                <View style={styles.connectionStatus}>
                  <View
                    style={[
                      styles.statusDot,
                      walletConnect.state.status === "ready"
                        ? styles.statusDotReady
                        : styles.statusDotMuted,
                    ]}
                  />
                  <Text style={styles.connectionStatusText}>
                    {walletConnect.state.status === "ready"
                      ? "Ready to pair"
                      : walletConnect.state.status === "starting"
                        ? "Starting WalletConnect…"
                        : walletConnect.state.status === "disabled"
                          ? "WalletConnect not configured"
                          : "WalletConnect unavailable"}
                  </Text>
                </View>
                {walletConnect.state.status === "disabled" ? (
                  <Text style={styles.sheetBody}>
                    WalletConnect is not configured in this build.
                  </Text>
                ) : walletConnect.state.status === "starting" ? (
                  <Text style={styles.sheetBody}>
                    WalletConnect is starting.
                  </Text>
                ) : !activeAccount ? (
                  <Text style={styles.sheetBody}>
                    Add an account before connecting.
                  </Text>
                ) : null}
                {walletConnect.state.status === "ready" && activeAccount ? (
                  pairingMode === "scanner" ? (
                    <>
                      <WalletConnectQrScanner
                        focused={routeFocused}
                        onCancel={closeSheet}
                        onPaired={() => setPairingMode("waiting")}
                        onPairingUri={pairScannedUri}
                        visible={activeSheet === "walletconnect"}
                      />
                      <Pressable
                        accessibilityRole="button"
                        onPress={() => setPairingMode("paste")}
                        style={({ pressed }) => [
                          styles.secondaryButton,
                          pressed && styles.pressed,
                        ]}
                      >
                        <Text style={styles.secondaryButtonText}>
                          Paste URI instead
                        </Text>
                      </Pressable>
                    </>
                  ) : pairingMode === "paste" ? (
                    <>
                      <WrenInput
                        autoCapitalize="none"
                        autoCorrect={false}
                        editable={!walletConnect.busy}
                        label="WalletConnect URI"
                        onChangeText={setPairingUri}
                        placeholder="wc:…"
                        spellCheck={false}
                        valueRole="technical"
                        value={pairingUri}
                      />
                      <Pressable
                        accessibilityRole="button"
                        accessibilityState={{
                          busy: walletConnect.busy,
                          disabled: !canPair,
                        }}
                        disabled={!canPair}
                        onPress={pair}
                        style={({ pressed }) => [
                          styles.primaryButton,
                          !canPair && styles.disabled,
                          pressed && canPair && styles.pressed,
                        ]}
                      >
                        <Text style={styles.primaryButtonText}>
                          {walletConnect.busy ? "Connecting…" : "Connect"}
                        </Text>
                      </Pressable>
                      <Pressable
                        accessibilityRole="button"
                        disabled={walletConnect.busy}
                        onPress={() => setPairingMode("scanner")}
                        style={({ pressed }) => [
                          styles.secondaryButton,
                          walletConnect.busy && styles.disabled,
                          pressed && !walletConnect.busy && styles.pressed,
                        ]}
                      >
                        <Text style={styles.secondaryButtonText}>
                          Scan QR code
                        </Text>
                      </Pressable>
                    </>
                  ) : (
                    <WrenStateView
                      actionLabel="Close"
                      message="Waiting for the app to send a connection request."
                      onAction={closeSheet}
                      title="Pairing ready"
                    />
                  )
                ) : null}
                {walletConnect.state.message && pairingMode !== "scanner" ? (
                  <Text accessibilityRole="alert" style={styles.error}>
                    {walletConnect.state.message}
                  </Text>
                ) : null}
              </>
            ) : null}
          </WrenSheet>
          <StatusBar style="light" />
        </KeyboardAvoidingView>
      </SafeAreaView>
    </WrenBackground>
  );
}

const QuickAction = forwardRef<
  React.ElementRef<typeof Pressable>,
  {
    readonly accessibilityHint?: string;
    readonly disabled?: boolean;
    readonly icon: WrenIconName;
    readonly label: string;
    readonly onPress: () => void;
    readonly wide?: boolean;
  }
>(function QuickAction(
  { accessibilityHint, disabled = false, icon, label, onPress, wide = false },
  ref,
) {
  return (
    <Pressable
      ref={ref}
      accessibilityHint={accessibilityHint}
      accessibilityLabel={label}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.quickAction,
        wide && styles.quickActionWide,
        disabled && styles.quickActionDisabled,
        pressed && !disabled && styles.quickActionPressed,
      ]}
    >
      <View style={styles.quickActionIcon}>
        <WrenIcon color={wrenColors.gold} name={icon} size={24} />
      </View>
      <Text style={styles.quickActionLabel}>{label}</Text>
    </Pressable>
  );
});

function WalletAssetPreviewRow({
  amount,
  chainColor: assetChainColor,
  chainId,
  contractAddress,
  error,
  hidden,
  name,
  native = false,
  network,
  onPress,
  presentation,
  quoteLoading,
  symbol,
}: Readonly<{
  amount: string;
  chainColor: string;
  chainId: string;
  contractAddress?: string;
  error: boolean;
  hidden: boolean;
  name: string;
  native?: boolean;
  network: string;
  onPress: () => void;
  presentation: ReturnType<typeof createAssetPricePresentation> | undefined;
  quoteLoading: boolean;
  symbol: string;
}>) {
  const { fontScale } = useWindowDimensions();
  const unitPrice = presentation?.unitPrice ?? (quoteLoading ? "$ …" : "$ —");
  const changePercent =
    presentation?.changePercent ?? (quoteLoading ? "…" : "—%");
  const holdingValue =
    presentation?.holdingValue ?? (quoteLoading ? "$ …" : "$ —");
  const accessibilityLabel = [
    name,
    symbol,
    `on ${network}`,
    hidden
      ? `account balance, change, and holding value hidden; unit price ${unitPrice}`
      : error
        ? "balance unavailable"
        : amount,
    hidden
      ? undefined
      : presentation
        ? `${unitPrice}, ${changePercent} over 24 hours, holding value ${holdingValue}`
        : quoteLoading
          ? "price loading"
          : "price unavailable",
  ]
    .filter(Boolean)
    .join(", ");
  return (
    <Pressable
      accessible
      accessibilityLabel={accessibilityLabel}
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [
        styles.assetTokenRow,
        pressed && styles.rowPressed,
      ]}
    >
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={[
          styles.assetRow,
          fontScale >= wrenTextScale.large && styles.assetRowLarge,
        ]}
      >
        <View style={styles.assetMarkSlot}>
          <AssetMark
            chainColor={assetChainColor}
            chainId={chainId}
            {...(contractAddress ? { contractAddress } : {})}
            native={native}
            symbol={symbol}
          />
        </View>
        <View style={styles.assetIdentity}>
          <Text style={[styles.assetNetwork, { color: assetChainColor }]}>
            {network}
          </Text>
          <Text style={styles.assetName}>{name}</Text>
        </View>
        <View
          style={[
            styles.assetAmount,
            fontScale >= wrenTextScale.large && styles.assetAmountLarge,
          ]}
        >
          <WalletAssetAmount
            display={amount}
            error={error}
            hidden={hidden}
            symbol={symbol}
          />
        </View>
      </View>
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={[
          styles.assetQuoteRow,
          fontScale >= wrenTextScale.large && styles.assetQuoteRowLarge,
        ]}
      >
        <Text style={styles.assetQuoteText}>
          {unitPrice}{" "}
          <Text
            style={[
              styles.assetQuoteChange,
              {
                color: priceChangeColor(presentation?.changeBasisPoints),
              },
            ]}
          >
            ({hidden ? "••••" : changePercent})
          </Text>
        </Text>
        <Text
          style={[
            styles.assetFiatValue,
            fontScale >= wrenTextScale.large && styles.assetFiatValueLarge,
          ]}
        >
          {hidden ? "$••••" : holdingValue}
        </Text>
      </View>
    </Pressable>
  );
}

function WalletAssetAmount({
  display,
  error,
  hidden,
  symbol,
}: Readonly<{
  display: string;
  error: boolean;
  hidden: boolean;
  symbol: string;
}>) {
  const suffix = ` ${symbol}`;
  const hasSymbol = !hidden && display.endsWith(suffix);
  const amount = hasSymbol ? display.slice(0, -suffix.length) : display;
  return (
    <Text style={[styles.assetAmountPrimary, error && styles.balanceError]}>
      {hidden ? "••••" : amount}
      {hasSymbol ? (
        <Text style={styles.assetAmountSymbol}> {symbol}</Text>
      ) : null}
    </Text>
  );
}

function SessionPermissionRow({
  configuredChains,
  disconnectBusy,
  onDisconnect,
  session,
}: Readonly<{
  configuredChains: readonly EvmChainConfig[];
  disconnectBusy: boolean;
  onDisconnect: () => void;
  session: WalletConnectSessionView;
}>) {
  const permissions = presentWalletConnectSessionPermissions(
    session,
    configuredChains,
  );
  const requester = presentWalletConnectRequester({
    label: session.name,
    url: session.url,
  });
  return (
    <View style={styles.sessionRow}>
      <View style={styles.sessionHeaderRow}>
        <View style={styles.sheetRowCopy}>
          <Text accessibilityRole="header" style={styles.sheetRowTitle}>
            {requester.label}
          </Text>
          <Text selectable style={styles.sheetBody}>
            {requester.url || "Origin not provided"}
          </Text>
        </View>
        <Pressable
          accessibilityLabel={`Disconnect ${requester.label}`}
          accessibilityRole="button"
          accessibilityState={{
            busy: disconnectBusy,
            disabled: disconnectBusy,
          }}
          disabled={disconnectBusy}
          onPress={onDisconnect}
          style={({ pressed }) => [
            styles.sessionDisconnect,
            disconnectBusy && styles.disabled,
            pressed && !disconnectBusy && styles.pressed,
          ]}
        >
          <Text style={styles.secondaryButtonText}>Disconnect</Text>
        </Pressable>
      </View>
      {session.permissionsAvailable ? (
        <View style={styles.sessionFacts}>
          <SessionPermissionFact
            label="Account"
            selectable
            value={permissions.account}
          />
          <SessionPermissionFact
            label="Networks"
            value={permissions.networks}
          />
          <SessionPermissionFact
            label="Granted methods"
            value={permissions.methods}
          />
          <SessionPermissionFact label="Expires" value={permissions.expires} />
        </View>
      ) : (
        <View style={styles.sessionFacts}>
          <Text style={styles.sheetBody}>
            Permission details were not reported by this session.
          </Text>
          <SessionPermissionFact label="Expires" value={permissions.expires} />
        </View>
      )}
    </View>
  );
}

function SessionPermissionFact({
  label,
  selectable = false,
  value,
}: Readonly<{ label: string; selectable?: boolean; value: string }>) {
  return (
    <View style={styles.sessionFact}>
      <Text style={styles.factLabel}>{label}</Text>
      <Text selectable={selectable} style={styles.factValue}>
        {value}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  safeArea: { backgroundColor: "transparent", flex: 1 },
  keyboard: { flex: 1 },
  walletHeader: {
    alignItems: "center",
    flexDirection: "row",
    gap: wrenSpace[3],
    minHeight: 48,
  },
  headerSpacer: { flex: 1 },
  headerActions: {
    alignItems: "center",
    flexDirection: "row",
    flexShrink: 0,
    gap: wrenSpace[2],
  },
  networkPill: {
    backgroundColor: "transparent",
    borderRadius: wrenRadii.sm,
    minHeight: 48,
    justifyContent: "center",
    maxWidth: 118,
    paddingHorizontal: wrenSpace[2],
  },
  networkPillContent: {
    alignItems: "center",
    flexDirection: "row",
    gap: 6,
  },
  networkIndicator: {
    borderRadius: 4,
    height: 8,
    width: 8,
  },
  networkPillText: {
    color: wrenColors.textSecondary,
    flexShrink: 1,
    fontFamily: wrenFonts.uiMedium,
    fontSize: 14,
    lineHeight: 19,
  },
  visibilityButton: {
    alignItems: "center",
    borderRadius: wrenRadii.sm,
    height: 24,
    justifyContent: "center",
    width: 24,
    zIndex: 1,
  },
  content: {
    paddingBottom: 36,
    paddingHorizontal: wrenSpace[5],
    paddingTop: 0,
  },
  contentWithAccount: { paddingTop: wrenSpace[3] },
  accountTrigger: {
    alignItems: "center",
    borderRadius: wrenRadii.sm,
    flex: 1,
    flexDirection: "row",
    gap: wrenSpace[2],
    minHeight: 48,
    minWidth: 0,
    paddingRight: wrenSpace[1],
  },
  accountMark: {
    alignItems: "center",
    backgroundColor: wrenColors.goldSoft,
    borderRadius: wrenRadii.sm,
    height: 28,
    justifyContent: "center",
    width: 28,
  },
  accountIdentity: { flex: 1, minWidth: 0 },
  accountName: {
    color: wrenColors.textSecondary,
    fontFamily: wrenFonts.uiMedium,
    fontSize: 15,
    lineHeight: 20,
  },
  accountAddress: {
    color: wrenColors.textMuted,
    flexShrink: 1,
    fontFamily: wrenFonts.monoRegular,
    fontSize: 11,
    lineHeight: 16,
  },
  accountAddressAction: {
    alignItems: "center",
    alignSelf: "flex-start",
    flexDirection: "row",
    gap: wrenSpace[2],
    maxWidth: "100%",
    minHeight: 24,
  },
  addressPressed: { opacity: 0.58 },
  totalBalance: {
    alignItems: "center",
    gap: 2,
    marginTop: wrenSpace[4],
    minHeight: 60,
  },
  totalBalanceHeading: {
    alignItems: "center",
    flexDirection: "row",
    gap: wrenSpace[2],
    height: 24,
    justifyContent: "center",
  },
  totalBalanceHeadingLarge: { maxWidth: "100%" },
  totalBalanceLabel: {
    color: wrenColors.textMuted,
    fontFamily: wrenFonts.monoMedium,
    fontSize: 11,
    letterSpacing: 1.5,
    lineHeight: 16,
    textAlign: "center",
  },
  walletError: { ...wrenTextStyles.small, color: wrenColors.danger },
  cachedEvidence: {
    color: wrenColors.warning,
    fontFamily: wrenFonts.uiRegular,
    fontSize: 11,
    marginTop: wrenSpace[1],
  },
  totalBalanceValue: {
    color: wrenColors.textPrimary,
    fontFamily: wrenFonts.monoRegular,
    fontSize: 28,
    letterSpacing: -0.7,
    lineHeight: 36,
    textAlign: "center",
  },
  totalBalanceValueButton: {
    alignItems: "center",
    borderRadius: wrenRadii.sm,
    justifyContent: "center",
    minHeight: 44,
    minWidth: 160,
    paddingHorizontal: wrenSpace[3],
  },
  totalBalanceValuePressed: { backgroundColor: wrenColors.hover },
  quickActions: {
    flexDirection: "row",
    gap: wrenSpace[2],
    marginTop: wrenSpace[4],
    minHeight: 58,
  },
  quickActionsLarge: { flexWrap: "wrap" },
  quickAction: {
    alignItems: "center",
    borderRadius: wrenRadii.sm,
    flex: 1,
    gap: wrenSpace[2],
    justifyContent: "center",
    minHeight: 58,
    minWidth: 0,
  },
  quickActionWide: { flexBasis: "46%" },
  quickActionDisabled: { opacity: 0.35 },
  quickActionPressed: {
    backgroundColor: wrenColors.hover,
    transform: [{ translateY: 1 }],
  },
  quickActionIcon: {
    alignItems: "center",
    height: 24,
    justifyContent: "center",
    width: 24,
  },
  quickActionLabel: {
    color: wrenColors.textSecondary,
    fontFamily: wrenFonts.uiMedium,
    fontSize: 13,
    lineHeight: 18,
  },
  balanceError: { color: wrenColors.danger, fontSize: 16, letterSpacing: 0 },
  sendButton: {
    alignItems: "center",
    backgroundColor: wrenColors.gold,
    borderBottomColor: "#655239",
    borderColor: wrenColors.goldHover,
    borderRadius: wrenRadii.sm,
    borderTopColor: wrenColors.goldHover,
    borderWidth: 1,
    flexDirection: "row",
    gap: 6,
    height: 40,
    paddingHorizontal: wrenSpace[3],
  },
  sendButtonPressed: {
    backgroundColor: wrenColors.goldActive,
    transform: [{ translateY: 1 }],
  },
  sendButtonText: {
    color: wrenColors.textInverse,
    fontFamily: wrenFonts.uiSemibold,
    fontSize: 12,
  },
  backupBanner: {
    alignItems: "flex-start",
    backgroundColor: wrenColors.goldSoft,
    borderColor: wrenColors.warningBorder,
    borderRadius: wrenRadii.sm,
    borderWidth: 1,
    flexDirection: "row",
    gap: wrenSpace[3],
    marginBottom: wrenSpace[4],
    padding: wrenSpace[4],
  },
  bannerIcon: {
    alignItems: "center",
    height: 28,
    justifyContent: "center",
    width: 28,
  },
  bannerCopy: { flex: 1, gap: 3 },
  backupTitle: {
    color: wrenColors.textPrimary,
    fontFamily: wrenFonts.uiSemibold,
    fontSize: 15,
  },
  backupBody: {
    color: wrenColors.textTertiary,
    fontFamily: wrenFonts.uiRegular,
    fontSize: 13,
    lineHeight: 18,
  },
  bannerButton: {
    alignItems: "center",
    backgroundColor: wrenColors.warning,
    borderRadius: wrenRadii.sm,
    justifyContent: "center",
    minHeight: 48,
    paddingHorizontal: wrenSpace[3],
  },
  bannerButtonText: {
    color: wrenColors.textInverse,
    fontFamily: wrenFonts.uiSemibold,
    fontSize: 12,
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
  sectionHeading: {
    color: wrenColors.textPrimary,
    fontFamily: wrenFonts.uiHeadingSemibold,
    fontSize: 18,
    lineHeight: 24,
  },
  balanceModule: { marginTop: wrenSpace[4] },
  sectionHeader: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
    marginBottom: 0,
    minHeight: 40,
  },
  sectionIdentity: {
    alignItems: "center",
    flexDirection: "row",
    gap: wrenSpace[2],
  },
  sectionActionButton: {
    alignItems: "center",
    borderRadius: wrenRadii.sm,
    justifyContent: "center",
    minHeight: 48,
    minWidth: 64,
  },
  sectionAction: {
    color: wrenColors.gold,
    fontFamily: wrenFonts.uiSemibold,
    fontSize: 12,
    paddingVertical: wrenSpace[2],
  },
  assetRow: {
    alignItems: "center",
    flexDirection: "row",
    minHeight: 42,
    paddingHorizontal: wrenSpace[1],
  },
  assetRowLarge: {
    alignItems: "flex-start",
    flexWrap: "wrap",
    paddingVertical: wrenSpace[1],
  },
  assetMarkSlot: {
    marginRight: wrenSpace[3],
  },
  assetIdentity: { flex: 1, justifyContent: "center" },
  assetName: {
    color: wrenColors.textPrimary,
    fontFamily: wrenFonts.uiSemibold,
    fontSize: 15,
    lineHeight: 19,
  },
  assetNetwork: {
    fontFamily: wrenFonts.uiMedium,
    fontSize: 10,
    letterSpacing: 0.7,
    textTransform: "uppercase",
  },
  assetAmount: {
    alignItems: "flex-end",
    alignSelf: "stretch",
    justifyContent: "flex-end",
    maxWidth: "52%",
    paddingBottom: 3,
  },
  assetAmountLarge: {
    alignItems: "flex-start",
    alignSelf: "auto",
    marginLeft: wrenSpace[12],
    maxWidth: undefined,
    paddingBottom: 0,
    width: "100%",
  },
  assetAmountPrimary: {
    color: wrenColors.textPrimary,
    flexShrink: 1,
    fontFamily: wrenFonts.monoMedium,
    fontSize: 15,
    lineHeight: 21,
    textAlign: "right",
  },
  assetAmountSymbol: {
    color: wrenColors.textSecondary,
    fontFamily: wrenFonts.uiSemibold,
    fontSize: 11,
    letterSpacing: 0.2,
  },
  assetQuoteRow: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
    minHeight: 18,
    paddingBottom: 2,
    paddingHorizontal: wrenSpace[1],
    paddingLeft: wrenSpace[12],
  },
  assetQuoteRowLarge: {
    alignItems: "flex-start",
    flexDirection: "column",
    gap: 0,
    paddingLeft: wrenSpace[12],
  },
  assetQuoteText: {
    color: wrenColors.textMuted,
    fontFamily: wrenFonts.monoRegular,
    fontSize: 11,
    lineHeight: 16,
  },
  assetQuoteChange: {
    color: wrenColors.textSecondary,
    fontFamily: wrenFonts.monoMedium,
    fontSize: 11,
    lineHeight: 16,
  },
  assetFiatValue: {
    color: wrenColors.textMuted,
    fontFamily: wrenFonts.monoMedium,
    fontSize: 12,
    lineHeight: 16,
    marginLeft: wrenSpace[3],
    textAlign: "right",
  },
  assetFiatValueLarge: { marginLeft: 0, textAlign: "left" },
  assetTokenRow: { borderRadius: wrenRadii.sm },
  assetValuationNote: {
    ...wrenTextStyles.caption,
    color: wrenColors.textMuted,
    paddingTop: wrenSpace[2],
  },
  accountEmpty: { marginTop: wrenSpace[6] },
  emptyArtworkShift: { transform: [{ translateX: 10 }] },
  emptyAction: { minWidth: 136 },
  rowPressed: { backgroundColor: wrenColors.hover },
  sheetAccountRow: {
    alignItems: "center",
    flexDirection: "row",
    minHeight: 62,
  },
  sheetAccountMark: {
    alignItems: "center",
    backgroundColor: wrenColors.goldSoft,
    borderRadius: wrenRadii.md,
    height: 38,
    justifyContent: "center",
    marginRight: wrenSpace[3],
    width: 38,
  },
  sheetRowCopy: { flex: 1 },
  sessionRow: {
    borderBottomColor: wrenColors.borderSubtle,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: wrenSpace[3],
    paddingVertical: wrenSpace[4],
  },
  sessionHeaderRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: wrenSpace[3],
    minHeight: 48,
  },
  sessionDisconnect: {
    alignItems: "center",
    justifyContent: "center",
    minHeight: 48,
    paddingHorizontal: wrenSpace[3],
  },
  sessionFacts: {
    backgroundColor: wrenColors.inset,
    borderColor: wrenColors.borderSubtle,
    borderRadius: wrenRadii.sm,
    borderWidth: 1,
    gap: wrenSpace[2],
    padding: wrenSpace[3],
  },
  sessionFact: { gap: wrenSpace[1] },
  sheetRowTitle: {
    color: wrenColors.textPrimary,
    fontFamily: wrenFonts.uiMedium,
    fontSize: 14,
  },
  sheetMono: {
    color: wrenColors.textMuted,
    fontFamily: wrenFonts.monoRegular,
    fontSize: 12,
    marginTop: 3,
  },
  networkChoiceMark: {
    alignItems: "center",
    backgroundColor: wrenColors.goldSoft,
    borderRadius: wrenRadii.md,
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
  receiveQrFrame: {
    alignItems: "center",
    alignSelf: "center",
    backgroundColor: "#ffffff",
    borderRadius: wrenRadii.md,
    padding: wrenSpace[3],
  },
  receiveAddress: {
    alignItems: "center",
    backgroundColor: wrenColors.inset,
    borderColor: wrenColors.borderSubtle,
    borderRadius: wrenRadii.sm,
    borderWidth: 1,
    flexDirection: "row",
    gap: wrenSpace[3],
    marginTop: wrenSpace[3],
    minHeight: 48,
    paddingHorizontal: wrenSpace[3],
    paddingVertical: wrenSpace[2],
  },
  receiveAddressText: {
    color: wrenColors.textPrimary,
    flex: 1,
    fontFamily: wrenFonts.monoRegular,
    fontSize: 12,
    lineHeight: 18,
  },
  receiveNetwork: {
    color: wrenColors.textSecondary,
    fontFamily: wrenFonts.uiMedium,
    fontSize: 13,
    marginTop: wrenSpace[3],
    textAlign: "center",
  },
  copyStatus: {
    color: wrenColors.textMuted,
    fontFamily: wrenFonts.uiRegular,
    fontSize: 12,
    marginTop: wrenSpace[2],
    textAlign: "center",
  },
  receiveNote: {
    ...wrenTextStyles.small,
    color: wrenColors.textMuted,
    marginTop: wrenSpace[2],
  },
  activeTag: {
    color: wrenColors.moss,
    fontFamily: wrenFonts.uiMedium,
    fontSize: 12,
  },
  sheetSectionTitle: {
    color: wrenColors.textPrimary,
    fontFamily: wrenFonts.uiSemibold,
    fontSize: 18,
    marginTop: wrenSpace[6],
  },
  sheetBody: {
    color: wrenColors.textTertiary,
    fontFamily: wrenFonts.uiRegular,
    fontSize: 14,
    lineHeight: 20,
    marginBottom: wrenSpace[4],
    marginTop: wrenSpace[2],
  },
  inputLabel: {
    color: wrenColors.textSecondary,
    fontFamily: wrenFonts.uiMedium,
    fontSize: 13,
    marginBottom: wrenSpace[2],
    marginTop: wrenSpace[2],
  },
  input: {
    backgroundColor: wrenColors.inset,
    borderColor: wrenColors.border,
    borderRadius: 0,
    borderWidth: 2,
    color: wrenColors.textPrimary,
    fontFamily: wrenFonts.monoRegular,
    fontSize: 14,
    minHeight: 48,
    paddingHorizontal: wrenSpace[3],
    paddingVertical: wrenSpace[3],
  },
  primaryButton: {
    alignItems: "center",
    alignSelf: "stretch",
    backgroundColor: wrenColors.gold,
    borderColor: wrenColors.goldHover,
    borderRadius: wrenRadii.sm,
    borderWidth: 1,
    justifyContent: "center",
    minHeight: 48,
    paddingHorizontal: wrenSpace[4],
    ...wrenShadows.control,
  },
  primaryButtonText: {
    color: wrenColors.textInverse,
    fontFamily: wrenFonts.uiSemibold,
    fontSize: 14,
  },
  secondaryButton: {
    alignItems: "center",
    alignSelf: "stretch",
    backgroundColor: wrenColors.elevated,
    borderColor: wrenColors.border,
    borderRadius: wrenRadii.sm,
    borderWidth: 1,
    justifyContent: "center",
    marginTop: wrenSpace[3],
    minHeight: 48,
    paddingHorizontal: wrenSpace[4],
  },
  secondaryButtonText: {
    color: wrenColors.textSecondary,
    fontFamily: wrenFonts.uiSemibold,
    fontSize: 14,
  },
  connectionStatus: {
    alignItems: "center",
    flexDirection: "row",
    gap: wrenSpace[2],
    marginBottom: wrenSpace[2],
  },
  statusDot: { borderRadius: 5, height: 10, width: 10 },
  statusDotReady: { backgroundColor: wrenColors.moss },
  statusDotMuted: { backgroundColor: wrenColors.textDisabled },
  connectionStatusText: {
    color: wrenColors.textSecondary,
    fontFamily: wrenFonts.uiMedium,
    fontSize: 14,
  },
  proposalIdentity: {
    alignItems: "center",
    flexDirection: "row",
    gap: wrenSpace[3],
    marginBottom: wrenSpace[4],
  },
  proposalMark: {
    alignItems: "center",
    backgroundColor: wrenColors.infoSoft,
    borderRadius: wrenRadii.lg,
    height: 46,
    justifyContent: "center",
    width: 46,
  },
  proposalName: {
    color: wrenColors.textPrimary,
    fontFamily: wrenFonts.uiSemibold,
    fontSize: 18,
  },
  proposalUrl: {
    color: wrenColors.textMuted,
    fontFamily: wrenFonts.monoRegular,
    fontSize: 11,
    marginTop: 3,
  },
  proposalFacts: {
    backgroundColor: wrenColors.inset,
    borderColor: wrenColors.borderSubtle,
    borderRadius: wrenRadii.md,
    borderWidth: 1,
    gap: wrenSpace[2],
    padding: wrenSpace[4],
  },
  factLabel: {
    color: wrenColors.textMuted,
    fontFamily: wrenFonts.uiMedium,
    fontSize: 11,
    letterSpacing: 0.7,
    marginTop: wrenSpace[2],
    textTransform: "uppercase",
  },
  factValue: {
    color: wrenColors.textSecondary,
    fontFamily: wrenFonts.monoRegular,
    fontSize: 12,
    lineHeight: 18,
  },
  danger: {
    color: wrenColors.danger,
    fontFamily: wrenFonts.uiMedium,
    fontSize: 13,
    lineHeight: 19,
    marginTop: wrenSpace[3],
  },
  warning: {
    color: wrenColors.warning,
    fontFamily: wrenFonts.uiMedium,
    fontSize: 13,
    lineHeight: 19,
    marginTop: wrenSpace[3],
  },
  sheetActions: { flexDirection: "row", gap: wrenSpace[3] },
  sheetActionButton: { flex: 1, marginTop: wrenSpace[3] },
  controlList: { gap: wrenSpace[1] },
  controlRow: {
    alignItems: "center",
    flexDirection: "row",
    minHeight: 62,
  },
  controlIcon: {
    alignItems: "center",
    height: 40,
    justifyContent: "center",
    marginRight: wrenSpace[3],
    width: 40,
  },
  controlLabel: {
    color: wrenColors.textPrimary,
    flex: 1,
    fontFamily: wrenFonts.uiMedium,
    fontSize: 15,
  },
  error: {
    color: wrenColors.danger,
    fontFamily: wrenFonts.uiRegular,
    fontSize: 13,
    lineHeight: 18,
    marginVertical: wrenSpace[2],
  },
  disabled: { opacity: 0.42 },
  pressed: { opacity: 0.74, transform: [{ translateY: 1 }] },
});
