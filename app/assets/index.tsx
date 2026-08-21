import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { useSQLiteContext } from "expo-sqlite";
import {
  type ElementRef,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AccessibilityInfo,
  FlatList,
  findNodeHandle,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  type ViewToken,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import {
  assetPortfolioTokenDefinition,
  formatAssetAmount,
} from "../../src/application/assetPortfolio";
import {
  ASSET_INVENTORY_SEARCH_MAX_LENGTH,
  assetInventoryResultStatus,
  filterAssetInventorySections,
  sortAssetInventoryRows,
} from "../../src/application/assetInventoryPresentation";
import { createAssetPricePresentation } from "../../src/application/assetPricePresentation";
import {
  readChainRegistry,
  selectHomeChain,
  type ChainRegistrySnapshot,
} from "../../src/application/chainRegistry";
import { nativeAuthorityCoordinator } from "../../src/application/nativeSecretAccounts";
import {
  assetPortfolioCachedEvidenceKind,
  useAssetPortfolio,
} from "../../src/application/useAssetPortfolio";
import { useAssetPortfolioPrices } from "../../src/application/useAssetPortfolioPrices";
import { useChainRegistry } from "../../src/application/useChainRegistry";
import { useEnabledAssetPortfolioPrices } from "../../src/application/useEnabledAssetPortfolioPrices";
import { useEnabledAssetPortfolios } from "../../src/application/useEnabledAssetPortfolios";
import {
  AssetBalanceRow,
  type AssetBalanceQuote,
} from "../../src/components/assets/AssetBalanceRow";
import { AssetSectionLabel } from "../../src/components/assets/AssetFacts";
import { useBalancePrivacyPresentation } from "../../src/components/assets/useBalancePrivacyPresentation";
import { WrenButton } from "../../src/components/WrenButton";
import { WrenEmptyState } from "../../src/components/WrenEmptyState";
import { WrenIcon } from "../../src/components/WrenIcon";
import { WrenInput } from "../../src/components/WrenInput";
import { WrenScreen } from "../../src/components/WrenScreen";
import { WrenStateView } from "../../src/components/WrenStateView";
import { NetworkMark } from "../../src/components/networks/NetworkMark";
import { useSingleAction } from "../../src/components/useSingleAction";
import { useSingleNavigation } from "../../src/components/useSingleNavigation";
import {
  useWrenReducedMotion,
  wrenColors,
  wrenFonts,
  wrenRadii,
  wrenSpace,
  wrenTextStyles,
} from "../../src/design/wren";
import { networkPresentationName } from "../../src/design/networkPresentation";
import type { AssetPortfolioPriceEntry } from "../../src/domain/assetPortfolioPrice";
import type { EvmChainConfig } from "../../src/domain/chain";
import type { BalancePrivacyScope } from "../../src/domain/balancePrivacy";

const emptyBalancesImage =
  require("../../assets/ui/wren-empty-balances-v2.png") as number;
type AssetScope = "home" | "all";
const ASSET_VIEWABILITY_DEBOUNCE_MS = 160;
const ASSET_VIEWABILITY_MINIMUM_VIEW_TIME_MS = 120;
const assetViewabilityConfig = Object.freeze({
  itemVisiblePercentThreshold: 60,
  minimumViewTime: ASSET_VIEWABILITY_MINIMUM_VIEW_TIME_MS,
});

interface AssetInventoryRow {
  readonly key: string;
  readonly amount: string;
  readonly balanceBaseUnits: bigint | undefined;
  readonly chainId: string;
  readonly contractAddress?: string;
  readonly decimals: number;
  readonly name: string;
  readonly native: boolean;
  readonly network: string;
  readonly quote: AssetBalanceQuote;
  readonly searchTerms: readonly string[];
  readonly symbol: string;
  readonly totalUsdMicros: bigint | undefined;
  readonly unverified: boolean;
}

interface AssetInventoryQuote {
  readonly quote: AssetBalanceQuote;
  readonly totalUsdMicros: bigint | undefined;
}

const compactAddress = (value: string) =>
  `${value.slice(0, 6)}…${value.slice(-4)}`;

export default function AssetsScreen() {
  const database = useSQLiteContext();
  const router = useRouter();
  const navigateOnce = useSingleNavigation();
  const networkSelectorFlight = useSingleAction();
  const { scope: scopeParameter } = useLocalSearchParams<{
    scope?: string | string[];
  }>();
  const { fontScale, width } = useWindowDimensions();
  const stacked = fontScale >= 1.35 || width < 360;
  const scope: AssetScope = scopeParameter === "all" ? "all" : "home";
  const [networkSelectorOpen, setNetworkSelectorOpen] = useState(false);
  const [networkSelectionBusy, setNetworkSelectionBusy] = useState<string>();
  const [networkFeedback, setNetworkFeedback] = useState<string>();
  const [query, setQuery] = useState("");
  const accountLauncher = useRef<ElementRef<typeof Pressable>>(null);
  const networkLauncher = useRef<ElementRef<typeof Pressable>>(null);
  const accountFocusPending = useRef(false);
  const focusRestoreTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const networkMutationPending = useRef(false);
  const visibleAssetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const visibleAssetGeneration = useRef(0);
  const chainRegistry = useChainRegistry(database);
  const assets = useAssetPortfolio(database, scope === "home");
  const allAssets = useEnabledAssetPortfolios(database, scope === "all");
  const allPortfolio =
    "portfolio" in allAssets ? allAssets.portfolio : undefined;
  const allPrices = useEnabledAssetPortfolioPrices(
    allPortfolio?.account ? allPortfolio.chains : undefined,
    scope === "all",
  );
  const portfolio = assets.phase === "ready" ? assets.portfolio : undefined;
  const prices = useAssetPortfolioPrices(
    database,
    portfolio?.account ? portfolio : undefined,
    scope === "home",
  );
  const cachedEvidenceKind = assetPortfolioCachedEvidenceKind(
    assets.phase === "ready" ? assets.cached : false,
    (prices.phase === "ready" || prices.phase === "loading")
      ? prices.cached
      : false,
  );
  const priceSnapshot =
    prices.phase === "ready" || prices.phase === "loading"
      ? prices.snapshot
      : undefined;
  const pricesByAssetId = useMemo(
    () =>
      new Map(
        priceSnapshot?.chains
          .flatMap((chain) => [
            ...(chain.nativeEntry
              ? ([[chain.nativeEntry.assetId, chain.nativeEntry]] as const)
              : []),
            ...chain.assets.flatMap((asset) =>
              asset.phase === "observed"
                ? ([[asset.assetId, asset.entry]] as const)
                : [],
            ),
          ]) ?? [],
      ),
    [priceSnapshot],
  );
  const requestedPriceAssetIds = useMemo(
    () =>
      new Set(
        prices.phase === "loading" ? prices.requestedAssetIds : [],
      ),
    [prices],
  );
  const requestedAllPriceAssetIds = useMemo(
    () =>
      new Set(
        allPrices.phase === "loading" ? allPrices.requestedAssetIds : [],
      ),
    [allPrices],
  );
  const allPricesByChain = useMemo(() => {
    const result = new Map<
      string,
      ReadonlyMap<string, AssetPortfolioPriceEntry>
    >();
    const chains =
      allPrices.phase === "ready"
        ? allPrices.chains
        : allPrices.phase === "loading"
          ? allPrices.chains
          : undefined;
    if (!chains) return result;
    for (const chain of chains) {
      result.set(
        chain.chainId,
        new Map(
          [
            ...(chain.nativeEntry
              ? ([[chain.nativeEntry.assetId, chain.nativeEntry]] as const)
              : []),
            ...chain.assets.flatMap((asset) =>
              asset.phase === "observed"
                ? ([[asset.assetId, asset.entry]] as const)
                : [],
            ),
          ],
        ),
      );
    }
    return result;
  }, [allPrices]);
  const chainSnapshot =
    chainRegistry.phase === "ready" ? chainRegistry.snapshot : undefined;
  const networkName = chainSnapshot
    ? networkPresentationName(
        chainSnapshot.selected.id,
        chainSnapshot.selected.name,
      )
    : assets.portfolio
      ? networkPresentationName(
          assets.portfolio.chain.id,
          assets.portfolio.chain.name,
        )
      : "Network";
  const visibleAccount =
    (assets.phase === "ready" ? assets.portfolio.account : undefined) ??
    allPortfolio?.account;

  useEffect(
    () => () => {
      if (focusRestoreTimer.current) clearTimeout(focusRestoreTimer.current);
      if (visibleAssetTimer.current) clearTimeout(visibleAssetTimer.current);
    },
    [],
  );

  useFocusEffect(
    useCallback(() => {
      if (!accountFocusPending.current) return;
      accountFocusPending.current = false;
      focusRestoreTimer.current = setTimeout(() => {
        const node = findNodeHandle(accountLauncher.current);
        if (node) AccessibilityInfo.setAccessibilityFocus(node);
        focusRestoreTimer.current = null;
      }, 350);
      return () => {
        if (focusRestoreTimer.current) {
          clearTimeout(focusRestoreTimer.current);
          focusRestoreTimer.current = null;
        }
      };
    }, []),
  );

  const openAccounts = useCallback(() => {
    accountFocusPending.current = true;
    navigateOnce({
      pathname: "/",
      params: { origin: "assets", sheet: "accounts" },
    });
  }, [navigateOnce]);

  const restoreNetworkFocus = useCallback(() => {
    if (focusRestoreTimer.current) clearTimeout(focusRestoreTimer.current);
    focusRestoreTimer.current = setTimeout(() => {
      const node = findNodeHandle(networkLauncher.current);
      if (node) AccessibilityInfo.setAccessibilityFocus(node);
      focusRestoreTimer.current = null;
    }, 350);
  }, []);

  const closeNetworkSelector = useCallback(() => {
    if (networkMutationPending.current) return;
    networkSelectorFlight.release();
    setNetworkSelectorOpen(false);
    restoreNetworkFocus();
  }, [networkSelectorFlight, restoreNetworkFocus]);

  const chooseAllNetworks = useCallback(() => {
    if (networkMutationPending.current) return;
    setNetworkFeedback(undefined);
    router.setParams({ scope: "all" });
    networkSelectorFlight.release();
    setNetworkSelectorOpen(false);
    restoreNetworkFocus();
  }, [networkSelectorFlight, restoreNetworkFocus, router]);

  const chooseHomeNetwork = useCallback(
    async (chain: EvmChainConfig) => {
      if (networkMutationPending.current) return;
      setNetworkFeedback(undefined);
      if (chainSnapshot?.selected.id === chain.id) {
        router.setParams({ scope: "" });
        networkSelectorFlight.release();
        setNetworkSelectorOpen(false);
        restoreNetworkFocus();
        return;
      }

      networkMutationPending.current = true;
      setNetworkSelectionBusy(chain.id);
      let mutationRejected = false;
      try {
        await selectHomeChain(database, nativeAuthorityCoordinator, chain.id);
      } catch {
        mutationRejected = true;
      }
      let authoritative: ChainRegistrySnapshot | undefined;
      try {
        authoritative = await readChainRegistry(database);
      } catch {
        // The selector reports that committed truth could not be reread.
      }
      networkMutationPending.current = false;
      setNetworkSelectionBusy(undefined);

      if (authoritative?.selected.id === chain.id) {
        router.setParams({ scope: "" });
        networkSelectorFlight.release();
        setNetworkSelectorOpen(false);
        if (mutationRejected) {
          setNetworkFeedback(
            "Home changed, but Wren could not finish syncing. Balances are refreshing.",
          );
        }
        restoreNetworkFocus();
        return;
      }
      setNetworkFeedback(
        mutationRejected
          ? "Home network did not change. Check the current selection and try again."
          : "Home changed, but the network list could not be reread. Try again before relying on balances.",
      );
    },
    [
      chainSnapshot?.selected.id,
      database,
      networkSelectorFlight,
      restoreNetworkFocus,
      router,
    ],
  );
  const goBack = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace("/");
  }, [router]);
  const refreshPortfolio = assets.refresh;
  const refreshAllPortfolios = allAssets.refresh;
  const refresh = useCallback(() => {
    if (scope === "all") {
      refreshAllPortfolios();
      return;
    }
    refreshPortfolio();
  }, [refreshAllPortfolios, refreshPortfolio, scope]);
  const requestVisibleAssetIds =
    scope === "all"
      ? allAssets.requestVisibleAssetIds
      : assets.requestVisibleAssetIds;
  const onViewableItemsChanged = useCallback(
    ({ viewableItems }: { viewableItems: ViewToken<AssetInventoryRow>[] }) => {
      const assetIds = viewableItems
        .flatMap((item) => (item.isViewable && item.item ? [item.item.key] : []))
        .slice(0, 32);
      const requestGeneration = ++visibleAssetGeneration.current;
      if (visibleAssetTimer.current) clearTimeout(visibleAssetTimer.current);
      visibleAssetTimer.current = setTimeout(() => {
        if (requestGeneration !== visibleAssetGeneration.current) return;
        requestVisibleAssetIds(assetIds);
        visibleAssetTimer.current = null;
      }, ASSET_VIEWABILITY_DEBOUNCE_MS);
    },
    [requestVisibleAssetIds],
  );

  const quoteFor = useCallback(
    (
      assetId: string,
      balanceBaseUnits: bigint | undefined,
      decimals: number,
    ): AssetInventoryQuote =>
      quoteFromEntries(
        pricesByAssetId,
        requestedPriceAssetIds.has(assetId),
        assetId,
        balanceBaseUnits,
        decimals,
      ),
    [pricesByAssetId, requestedPriceAssetIds],
  );

  const homeRows = useMemo<readonly AssetInventoryRow[]>(() => {
    if (assets.phase !== "ready" || !assets.portfolio.account) return [];
    const chain = assets.portfolio.chain;
    const nativeBalanceBaseUnits =
      assets.portfolio.nativeBalance.phase === "ready"
        ? assets.portfolio.nativeBalance.snapshot.balance.baseUnits
        : undefined;
    const nativeQuote = quoteFor(
      `${chain.id}/native`,
      nativeBalanceBaseUnits,
      chain.nativeCurrency.decimals,
    );
    const rows: AssetInventoryRow[] = [
      Object.freeze({
        key: `${chain.id}/native`,
        amount:
          assets.portfolio.nativeBalance.phase === "ready"
            ? formatAssetAmount(
                assets.portfolio.nativeBalance.snapshot.balance.baseUnits,
                chain.nativeCurrency.decimals,
                chain.nativeCurrency.symbol,
                4,
              )
            : "Unavailable",
        balanceBaseUnits: nativeBalanceBaseUnits,
        chainId: chain.id,
        decimals: chain.nativeCurrency.decimals,
        name: chain.nativeCurrency.name,
        native: true,
        network: networkName,
        quote: nativeQuote.quote,
        searchTerms: Object.freeze([
          chain.nativeCurrency.name,
          chain.nativeCurrency.symbol,
          networkName,
        ]),
        symbol: chain.nativeCurrency.symbol,
        totalUsdMicros: nativeQuote.totalUsdMicros,
        unverified: false,
      }),
      ...assets.portfolio.tokens.map((token) => {
        const { balance } = token;
        const definition = assetPortfolioTokenDefinition(token);
        const balanceBaseUnits =
          balance.phase === "ready" ? balance.snapshot.baseUnits : undefined;
        const tokenQuote = quoteFor(
          definition.assetId,
          balanceBaseUnits,
          definition.decimals,
        );
        return Object.freeze({
          key: definition.assetId,
          amount:
            balance.phase === "ready"
              ? formatAssetAmount(
                  balance.snapshot.baseUnits,
                  definition.decimals,
                  definition.symbol,
                  4,
                )
              : "Unavailable",
          balanceBaseUnits,
          chainId: definition.chainId,
          contractAddress: definition.contractAddress,
          decimals: definition.decimals,
          name: definition.name,
          native: false,
          network: networkName,
          quote: tokenQuote.quote,
          searchTerms: Object.freeze([
            definition.name,
            definition.symbol,
            networkName,
          ]),
          symbol: definition.symbol,
          totalUsdMicros: tokenQuote.totalUsdMicros,
          unverified: token.record !== undefined,
        });
      }),
    ];
    return sortAssetInventoryRows(rows);
  }, [assets, networkName, quoteFor]);

  const allRows = useMemo<readonly AssetInventoryRow[]>(() => {
    if (!allPortfolio?.account) return [];
    return sortAssetInventoryRows(
      allPortfolio.chains.flatMap((chainPortfolio) => {
        const chain = chainPortfolio.chain;
        const network = networkPresentationName(chain.id, chain.name);
        const entries =
          allPricesByChain.get(chain.id) ??
          new Map<string, AssetPortfolioPriceEntry>();
        const nativeBalanceBaseUnits =
          chainPortfolio.nativeBalance.phase === "ready"
            ? chainPortfolio.nativeBalance.snapshot.balance.baseUnits
            : undefined;
        const nativeQuote = quoteFromEntries(
          entries,
          requestedAllPriceAssetIds.has(`${chain.id}/native`),
          `${chain.id}/native`,
          nativeBalanceBaseUnits,
          chain.nativeCurrency.decimals,
        );
        const rows: AssetInventoryRow[] = [
          Object.freeze({
            key: `${chain.id}/native`,
            amount:
              chainPortfolio.nativeBalance.phase === "ready"
                ? formatAssetAmount(
                    chainPortfolio.nativeBalance.snapshot.balance.baseUnits,
                    chain.nativeCurrency.decimals,
                    chain.nativeCurrency.symbol,
                    4,
                  )
                : "Unavailable",
            balanceBaseUnits: nativeBalanceBaseUnits,
            chainId: chain.id,
            decimals: chain.nativeCurrency.decimals,
            name: chain.nativeCurrency.name,
            native: true,
            network,
            quote: nativeQuote.quote,
            searchTerms: Object.freeze([
              chain.nativeCurrency.name,
              chain.nativeCurrency.symbol,
              network,
            ]),
            symbol: chain.nativeCurrency.symbol,
            totalUsdMicros: nativeQuote.totalUsdMicros,
            unverified: false,
          }),
          ...chainPortfolio.tokens.map((token) => {
            const { balance } = token;
            const definition = assetPortfolioTokenDefinition(token);
            const balanceBaseUnits =
              balance.phase === "ready"
                ? balance.snapshot.baseUnits
                : undefined;
            const tokenQuote = quoteFromEntries(
              entries,
              requestedAllPriceAssetIds.has(definition.assetId),
              definition.assetId,
              balanceBaseUnits,
              definition.decimals,
            );
            return Object.freeze({
              key: definition.assetId,
              amount:
                balance.phase === "ready"
                  ? formatAssetAmount(
                      balance.snapshot.baseUnits,
                      definition.decimals,
                      definition.symbol,
                      4,
                    )
                  : "Unavailable",
              balanceBaseUnits,
              chainId: definition.chainId,
              contractAddress: definition.contractAddress,
              decimals: definition.decimals,
              name: definition.name,
              native: false,
              network,
              quote: tokenQuote.quote,
              searchTerms: Object.freeze([
                definition.name,
                definition.symbol,
                network,
              ]),
              symbol: definition.symbol,
              totalUsdMicros: tokenQuote.totalUsdMicros,
              unverified: token.record !== undefined,
            });
          }),
        ];
        return rows;
      }),
    );
  }, [allPortfolio, allPricesByChain, requestedAllPriceAssetIds]);

  const inventoryRows = scope === "all" ? allRows : homeRows;
  const privacyScopes = useMemo<readonly BalancePrivacyScope[]>(
    () =>
      visibleAccount
        ? inventoryRows.flatMap((row) =>
            row.native
              ? []
              : [
                  Object.freeze({
                    accountId: visibleAccount.id,
                    chainId: row.chainId as BalancePrivacyScope["chainId"],
                    assetId: row.key as BalancePrivacyScope["assetId"],
                  }),
                ],
          )
        : [],
    [inventoryRows, visibleAccount],
  );
  const privacy = useBalancePrivacyPresentation(database, privacyScopes);
  const visibleInventoryRows = useMemo(
    () =>
      inventoryRows.filter(
        (row) => row.native || !privacy.hiddenAssetIds.has(row.key),
      ),
    [inventoryRows, privacy.hiddenAssetIds],
  );
  const filteredRows = useMemo(
    () =>
      filterAssetInventorySections(
        [Object.freeze({ key: "assets", data: visibleInventoryRows })],
        query,
      )[0]?.data ?? [],
    [query, visibleInventoryRows],
  );
  const resultStatus = assetInventoryResultStatus(
    filteredRows.length,
    visibleInventoryRows.length,
    query,
  );
  const balancesUnavailable =
    scope === "all"
      ? (allPortfolio?.chains.some(
          (chainPortfolio) =>
            chainPortfolio.nativeBalance.phase !== "ready" ||
            chainPortfolio.tokens.some(
              ({ balance }) => balance.phase !== "ready",
            ),
        ) ?? false)
      : assets.phase === "ready" &&
        (assets.portfolio.nativeBalance.phase !== "ready" ||
          assets.portfolio.tokens.some(
            ({ balance }) => balance.phase !== "ready",
          ));
  const inventoryLoaded =
    scope === "all"
      ? Boolean(allPortfolio)
      : assets.phase === "ready";
  const addToken = useCallback(
    () => void navigateOnce("/assets/add"),
    [navigateOnce],
  );
  const manageTokens = useCallback(
    () => void navigateOnce("/assets/manage"),
    [navigateOnce],
  );
  const renderAsset = useCallback(
    ({ item }: Readonly<{ item: AssetInventoryRow }>) => (
      <AssetBalanceRow
        amount={item.amount}
        chainId={item.chainId}
        {...(item.contractAddress
          ? { contractAddress: item.contractAddress }
          : {})}
        name={item.name}
        native={item.native}
        network={item.network}
        showNetwork={scope === "all"}
        {...(item.contractAddress
          ? {
              onPress: () =>
                navigateOnce({
                  pathname: "/assets/[contractAddress]",
                  params: {
                    contractAddress: item.contractAddress as string,
                    chainId: item.chainId,
                  },
                }),
            }
          : {})}
        quote={item.quote}
        symbol={item.symbol}
        masked={privacy.accountValuesHidden}
        unverified={item.unverified}
      />
    ),
    [navigateOnce, privacy.accountValuesHidden, scope],
  );

  const listEmptyComponent =
    scope === "all" ? (
      allAssets.phase === "loading" && !allPortfolio ? (
        <WrenStateView
          kind="loading"
          message="Reading enabled networks without changing Home."
          title="Reading all networks…"
        />
      ) : allAssets.phase === "error" && !allPortfolio ? (
        <WrenStateView
          actionLabel="Try again"
          kind="error"
          message={allAssets.message}
          onAction={allAssets.refresh}
          title="All networks unavailable"
        />
      ) : !allPortfolio?.account ? (
        <WrenEmptyState
          action={<WrenButton label="Add account" onPress={openAccounts} />}
          image={emptyBalancesImage}
          message="Add an account from Wallet to read balances."
          title="No account"
        />
      ) : (
        <WrenStateView
          kind="empty"
          message="Try a different asset name, symbol, or network."
          title="No matching assets"
        />
      )
    ) : assets.phase === "loading" ? (
      <WrenStateView
        kind="loading"
        message="Balances are checked against your configured RPC."
        title="Reading assets…"
      />
    ) : assets.phase === "error" ? (
      <WrenStateView
        actionLabel="Try again"
        kind="error"
        message={assets.message}
        onAction={assets.refresh}
        title="Assets unavailable"
      />
    ) : !assets.portfolio.account ? (
      <WrenEmptyState
        action={
          <WrenButton
            label="Add account"
            onPress={openAccounts}
            style={styles.emptyAction}
          />
        }
        image={emptyBalancesImage}
        message="Add an account from Wallet to read balances."
        title="No account"
      />
    ) : (
      <WrenStateView
        kind="empty"
        message="Try a different asset name, symbol, or network."
        title="No matching assets"
      />
    );

  return (
    <WrenScreen
      contentStyle={styles.screenContent}
      headerAction={
        <Pressable
          accessibilityHint={
            "Choose an enabled network before checking a token"
          }
          accessibilityLabel="Add token"
          accessibilityRole="button"
          onPress={addToken}
          style={({ pressed }) => [
            styles.headerAction,
            pressed && styles.pressed,
          ]}
        >
          <Text style={styles.headerActionText}>Add token</Text>
        </Pressable>
      }
      onBack={goBack}
      scroll={false}
      subtitle="Balances and local tokens."
      title="Assets"
    >
      <FlatList
        automaticallyAdjustKeyboardInsets
        contentContainerStyle={styles.listContent}
        data={filteredRows}
        keyboardShouldPersistTaps="handled"
        keyExtractor={(item) => item.key}
        ListEmptyComponent={listEmptyComponent}
        ListFooterComponent={
          inventoryLoaded && visibleAccount ? (
            <View style={styles.footerGroup}>
              {scope === "home" &&
              query.trim().length === 0 &&
              assets.phase === "ready" &&
              assets.portfolio.tokens.length === 0 ? (
                <Text style={styles.emptyNote}>
                  No tokens yet. Tokens appear here after Wren checks this
                  network.
                </Text>
              ) : null}
              {balancesUnavailable ? (
                <Text style={styles.balanceUnavailable}>
                  Some balances are unavailable.
                </Text>
              ) : null}
              {scope === "home" && cachedEvidenceKind !== "none" ? (
                <Text style={styles.cachedNote}>
                  {cachedEvidenceKind === "balances"
                    ? "Showing last known balances while Wren refreshes."
                    : cachedEvidenceKind === "prices"
                      ? "Showing last known prices while Wren refreshes."
                      : "Showing last known data while Wren refreshes."}
                </Text>
              ) : null}
              {scope === "home" &&
              assets.phase === "ready" &&
              assets.refreshing &&
              cachedEvidenceKind === "none" ? (
                <Text accessibilityLiveRegion="polite" style={styles.cachedNote}>
                  Loading more balances…
                </Text>
              ) : null}
              {scope === "all" && allAssets.phase === "loading" ? (
                <Text accessibilityLiveRegion="polite" style={styles.cachedNote}>
                  Loading more balances…
                </Text>
              ) : null}
              {scope === "all" && allAssets.phase === "error" ? (
                <Text accessibilityRole="alert" style={styles.balanceUnavailable}>
                  Couldn’t refresh. Balances may be out of date.
                </Text>
              ) : null}
              <Text style={styles.footnote}>
                {scope === "all"
                  ? "Balances via each enabled network connection. Prices by DefiLlama. Tokens are locally added or found from Wren’s reviewed catalog."
                  : "Balances via your network connection. Prices by DefiLlama. Tokens are locally added or found from Wren’s reviewed catalog."}
              </Text>
            </View>
          ) : null
        }
        ListHeaderComponent={
          <View style={styles.listHeader}>
            <View
              style={[
                styles.selectorRow,
                stacked && styles.selectorRowStacked,
              ]}
            >
              <Pressable
                ref={accountLauncher}
                accessibilityHint="Opens Wallet account management"
                accessibilityLabel={
                  visibleAccount
                    ? `Primary account ${visibleAccount.address}`
                    : "Manage accounts in Wallet"
                }
                accessibilityRole="button"
                onPress={openAccounts}
                style={({ pressed }) => [
                  styles.selector,
                  stacked && styles.selectorStacked,
                  pressed && styles.pressed,
                ]}
              >
                <View style={styles.selectorIcon}>
                  <WrenIcon color={wrenColors.gold} name="account" size={18} />
                </View>
                <View style={styles.selectorCopy}>
                  <Text style={styles.selectorLabel}>Primary account</Text>
                  <Text numberOfLines={1} style={styles.selectorValueMono}>
                    {visibleAccount
                      ? compactAddress(visibleAccount.address)
                      : "Manage accounts"}
                  </Text>
                </View>
              </Pressable>
              <Pressable
                ref={networkLauncher}
                accessibilityHint="Choose Home or show all enabled networks"
                accessibilityLabel={
                  scope === "all"
                    ? "Network scope, All networks"
                    : `Network scope, ${networkName}, Home`
                }
                accessibilityRole="button"
                accessibilityState={{
                  busy: chainRegistry.phase === "loading",
                }}
                disabled={networkSelectionBusy !== undefined}
                onPress={() =>
                  networkSelectorFlight.run(() => {
                    setNetworkSelectorOpen(true);
                  })
                }
                style={({ pressed }) => [
                  styles.selector,
                  stacked && styles.selectorStacked,
                  pressed && styles.pressed,
                ]}
              >
                <View style={styles.selectorIcon}>
                  <WrenIcon color={wrenColors.gold} name="network" size={18} />
                </View>
                <View style={styles.selectorCopy}>
                  <Text style={styles.selectorLabel}>Network scope</Text>
                  <Text numberOfLines={1} style={styles.selectorValue}>
                    {scope === "all" ? "All networks" : networkName}
                  </Text>
                </View>
                <WrenIcon
                  color={wrenColors.textMuted}
                  name="chevron-down"
                  size={14}
                />
              </Pressable>
            </View>
            {networkFeedback ? (
              <Text accessibilityLiveRegion="polite" style={styles.feedback}>
                {networkFeedback}
              </Text>
            ) : null}
            <View style={styles.searchRow}>
              <View style={styles.searchInput}>
                <WrenInput
                  autoCapitalize="none"
                  autoCorrect={false}
                  label="Search assets"
                  maxLength={ASSET_INVENTORY_SEARCH_MAX_LENGTH}
                  onChangeText={setQuery}
                  placeholder="Name or symbol"
                  returnKeyType="search"
                  value={query}
                />
              </View>
              <Pressable
                accessibilityLabel="Clear asset search"
                accessibilityRole="button"
                accessibilityState={{ disabled: query.length === 0 }}
                disabled={query.length === 0}
                onPress={() => setQuery("")}
                style={({ pressed }) => [
                  styles.clearAction,
                  pressed && styles.pressed,
                  query.length === 0 && styles.disabled,
                ]}
              >
                <Text style={styles.clearActionText}>Clear</Text>
              </Pressable>
            </View>
            {inventoryLoaded ? (
              <Text accessibilityLiveRegion="polite" style={styles.resultStatus}>
                {resultStatus}
              </Text>
            ) : null}
            <View style={styles.sectionHeader}>
              <AssetSectionLabel>Balances</AssetSectionLabel>
              <View style={styles.sectionActions}>
                <Pressable
                  accessibilityLabel="Refresh balances"
                  accessibilityRole="button"
                  onPress={refresh}
                  style={({ pressed }) => [
                    styles.sectionAction,
                    pressed && styles.pressed,
                  ]}
                >
                  <Text style={styles.sectionActionText}>Refresh</Text>
                </Pressable>
                <Pressable
                  accessibilityLabel="Manage custom tokens"
                  accessibilityRole="button"
                  onPress={manageTokens}
                  style={({ pressed }) => [
                    styles.sectionAction,
                    pressed && styles.pressed,
                  ]}
                >
                  <Text style={styles.sectionActionText}>Manage</Text>
                </Pressable>
              </View>
            </View>
          </View>
        }
        refreshControl={
          <RefreshControl
            colors={[wrenColors.gold]}
            onRefresh={refresh}
            progressBackgroundColor={wrenColors.panelStrong}
            refreshing={
              scope === "all"
                ? allAssets.phase === "loading"
                : assets.phase === "loading" ||
                  (assets.phase === "ready" && assets.refreshing)
            }
            tintColor={wrenColors.gold}
          />
        }
        renderItem={renderAsset}
        onViewableItemsChanged={onViewableItemsChanged}
        showsVerticalScrollIndicator={false}
        style={styles.list}
        viewabilityConfig={assetViewabilityConfig}
      />

      <NetworkScopeModal
        busyChainId={networkSelectionBusy}
        error={
          chainRegistry.phase === "error" ? chainRegistry.message : undefined
        }
        onChooseAll={chooseAllNetworks}
        onChooseHome={(chain) => void chooseHomeNetwork(chain)}
        onClose={closeNetworkSelector}
        onShown={networkSelectorFlight.release}
        onManage={() => {
          if (networkMutationPending.current) return;
          networkSelectorFlight.release();
          setNetworkSelectorOpen(false);
          navigateOnce("/networks");
        }}
        onRetry={() => void chainRegistry.refresh()}
        feedback={networkFeedback}
        scope={scope}
        snapshot={chainSnapshot}
        visible={networkSelectorOpen}
      />
    </WrenScreen>
  );
}

function quoteFromEntries(
  entries: ReadonlyMap<string, AssetPortfolioPriceEntry>,
  loading: boolean,
  assetId: string,
  balanceBaseUnits: bigint | undefined,
  decimals: number,
): AssetInventoryQuote {
  const entry = entries.get(assetId);
  if (entry?.phase === "priced" && balanceBaseUnits !== undefined) {
    const presentation = createAssetPricePresentation({
      balanceBaseUnits,
      decimals,
      currentPriceUsdMicros: entry.currentUsdMicrodollars,
      previousPriceUsdMicros: entry.previousUsdMicrodollars,
    });
    const changeTone =
      presentation.changeBasisPoints === null ||
      presentation.changeBasisPoints === 0n
        ? "neutral"
        : presentation.changeBasisPoints > 0n
          ? "positive"
          : "negative";
    return Object.freeze({
      quote: Object.freeze({
        unitPrice: presentation.unitPrice,
        changePercent: presentation.changePercent,
        positionValue: presentation.holdingValue,
        changeTone,
        accessibilityLabel: `${presentation.unitPrice} unit price, ${presentation.changePercent} over 24 hours, ${presentation.holdingValue} position value. DefiLlama quote`,
      }),
      totalUsdMicros: presentation.totalUsdMicros,
    });
  }
  return Object.freeze({
    quote: Object.freeze({
      unitPrice: loading ? "$ …" : "$ —",
      changePercent: loading ? "…" : "—%",
      positionValue: loading ? "$ …" : "$ —",
      changeTone: "neutral",
      accessibilityLabel: loading
        ? "DefiLlama quote loading"
        : "DefiLlama quote unavailable",
    }),
    totalUsdMicros: undefined,
  });
}

function NetworkScopeModal({
  busyChainId,
  error,
  feedback,
  onChooseAll,
  onChooseHome,
  onClose,
  onManage,
  onRetry,
  onShown,
  scope,
  snapshot,
  visible,
}: Readonly<{
  busyChainId: string | undefined;
  error: string | undefined;
  feedback: string | undefined;
  onChooseAll: () => void;
  onChooseHome: (chain: EvmChainConfig) => void;
  onClose: () => void;
  onManage: () => void;
  onRetry: () => void;
  onShown: () => void;
  scope: AssetScope;
  snapshot: ChainRegistrySnapshot | undefined;
  visible: boolean;
}>) {
  const titleRef = useRef<Text>(null);
  const reduceMotion = useWrenReducedMotion();
  const enabled = useMemo(
    () => snapshot?.chains.filter((chain) => chain.enabled) ?? [],
    [snapshot],
  );
  const mainnets = enabled.filter((chain) => !chain.testnet);
  const testnets = enabled.filter((chain) => chain.testnet);
  const mutationBusy = busyChainId !== undefined;
  const focusTitle = () => {
    const node = findNodeHandle(titleRef.current);
    if (node) AccessibilityInfo.setAccessibilityFocus(node);
  };

  const renderChain = (chain: EvmChainConfig) => {
    const home = snapshot?.selected.id === chain.id;
    const selected = scope === "home" && home;
    const name = networkPresentationName(chain.id, chain.name);
    const saving = busyChainId === chain.id;
    return (
      <Pressable
        key={chain.id}
        accessibilityLabel={`${name}, ${home ? "Home network" : "set as Home network"}${selected ? ", selected scope" : ""}${saving ? ", saving" : ""}`}
        accessibilityRole="radio"
        accessibilityState={{
          busy: saving,
          checked: selected,
          disabled: mutationBusy,
        }}
        disabled={mutationBusy}
        onPress={() => onChooseHome(chain)}
        style={({ pressed }) => [
          styles.networkOption,
          pressed && styles.pressed,
          mutationBusy && !saving && styles.disabled,
        ]}
      >
        <NetworkMark chainId={chain.id} size={26} testnet={chain.testnet} />
        <View style={styles.networkOptionCopy}>
          <Text style={styles.networkOptionTitle}>{name}</Text>
          <Text style={styles.networkOptionDetail}>
            {home ? "Home" : "Set as Home"}
          </Text>
        </View>
        {home ? (
          <WrenIcon color={wrenColors.gold} name="verified" size={18} />
        ) : null}
      </Pressable>
    );
  };

  return (
    <Modal
      animationType={reduceMotion ? "none" : "slide"}
      onRequestClose={onClose}
      onShow={() => {
        onShown();
        focusTitle();
      }}
      statusBarTranslucent
      transparent
      visible={visible}
    >
      <View style={styles.modalRoot}>
        <Pressable
          accessibilityLabel="Close network scope"
          accessibilityRole="button"
          accessibilityState={{ disabled: mutationBusy }}
          disabled={mutationBusy}
          onPress={onClose}
          style={styles.modalBackdrop}
        />
        <SafeAreaView
          accessibilityViewIsModal
          edges={["bottom"]}
          style={styles.sheet}
        >
          <View style={styles.sheetHeader}>
            <Text
              accessibilityRole="header"
              ref={titleRef}
              style={styles.sheetTitle}
            >
              Network scope
            </Text>
            <Pressable
              accessibilityLabel="Close network scope"
              accessibilityRole="button"
              accessibilityState={{ disabled: mutationBusy }}
              disabled={mutationBusy}
              onPress={onClose}
              style={({ pressed }) => [
                styles.sheetClose,
                pressed && styles.pressed,
                mutationBusy && styles.disabled,
              ]}
            >
              <Text style={styles.sheetCloseText}>Done</Text>
            </Pressable>
          </View>
          <ScrollView
            contentContainerStyle={styles.sheetContent}
            showsVerticalScrollIndicator={false}
          >
            <View accessibilityRole="radiogroup" style={styles.networkGroups}>
              <Pressable
                accessibilityHint="Does not change the Home network"
                accessibilityLabel="All enabled networks"
                accessibilityRole="radio"
                accessibilityState={{
                  checked: scope === "all",
                  disabled: mutationBusy,
                }}
                disabled={mutationBusy}
                onPress={onChooseAll}
                style={({ pressed }) => [
                  styles.networkOption,
                  pressed && styles.pressed,
                  mutationBusy && styles.disabled,
                ]}
              >
                <View style={styles.allNetworkMark}>
                  <WrenIcon color={wrenColors.gold} name="network" size={20} />
                </View>
                <View style={styles.networkOptionCopy}>
                  <Text style={styles.networkOptionTitle}>All networks</Text>
                  <Text style={styles.networkOptionDetail}>
                    Enabled networks · Home unchanged
                  </Text>
                </View>
                {scope === "all" ? (
                  <WrenIcon color={wrenColors.gold} name="verified" size={18} />
                ) : null}
              </Pressable>

              {!snapshot ? (
                <WrenStateView
                  {...(error
                    ? { actionLabel: "Try again", onAction: onRetry }
                    : {})}
                  icon="network"
                  kind={error ? "error" : "loading"}
                  message={error ?? "Reading enabled networks on this device."}
                  title={error ? "Networks unavailable" : "Loading networks…"}
                />
              ) : (
                <View style={styles.networkGroup}>
                  {mainnets.map(renderChain)}
                </View>
              )}
              {snapshot && testnets.length > 0 ? (
                <View style={styles.networkGroupBlock}>
                  <AssetSectionLabel>Testnets</AssetSectionLabel>
                  <View style={styles.networkGroup}>
                    {testnets.map(renderChain)}
                  </View>
                </View>
              ) : null}
            </View>
            {feedback ? (
              <Text accessibilityRole="alert" style={styles.sheetFeedback}>
                {feedback}
              </Text>
            ) : null}
            <WrenButton
              disabled={mutationBusy}
              label="Manage networks"
              onPress={onManage}
              variant="secondary"
            />
          </ScrollView>
        </SafeAreaView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  pressed: { opacity: 0.62 },
  disabled: { opacity: 0.48 },
  screenContent: { flex: 1, paddingBottom: 0 },
  headerAction: {
    alignItems: "center",
    justifyContent: "center",
    minHeight: 48,
    minWidth: 72,
    paddingHorizontal: wrenSpace[2],
  },
  headerActionText: {
    color: wrenColors.gold,
    fontFamily: wrenFonts.uiSemibold,
    fontSize: 13,
  },
  listContent: {
    flexGrow: 1,
    paddingBottom: wrenSpace[12],
  },
  list: { flex: 1 },
  listHeader: { gap: wrenSpace[3] },
  selectorRow: {
    alignItems: "stretch",
    flexDirection: "row",
    gap: wrenSpace[2],
  },
  selectorRowStacked: { flexDirection: "column" },
  selector: {
    alignItems: "center",
    borderRadius: wrenRadii.sm,
    flex: 1,
    flexDirection: "row",
    gap: wrenSpace[2],
    minHeight: 48,
    minWidth: 0,
    paddingHorizontal: wrenSpace[2],
  },
  selectorStacked: { flex: 0, width: "100%" },
  selectorIcon: {
    alignItems: "center",
    height: 32,
    justifyContent: "center",
    width: 32,
  },
  selectorCopy: { flex: 1, minWidth: 0 },
  selectorLabel: {
    ...wrenTextStyles.caption,
    color: wrenColors.textMuted,
  },
  selectorValue: {
    ...wrenTextStyles.small,
    color: wrenColors.textPrimary,
    fontFamily: wrenFonts.uiSemibold,
  },
  selectorValueMono: {
    color: wrenColors.textMuted,
    fontFamily: wrenFonts.monoRegular,
    fontSize: 12,
    lineHeight: 17,
  },
  feedback: {
    ...wrenTextStyles.caption,
    color: wrenColors.warning,
  },
  resultStatus: { ...wrenTextStyles.caption, color: wrenColors.textMuted },
  searchRow: {
    alignItems: "flex-end",
    flexDirection: "row",
    gap: wrenSpace[2],
  },
  searchInput: { flex: 1, minWidth: 0 },
  clearAction: {
    alignItems: "center",
    borderRadius: wrenRadii.sm,
    justifyContent: "center",
    minHeight: 48,
    minWidth: 48,
  },
  clearActionText: {
    ...wrenTextStyles.small,
    color: wrenColors.gold,
    fontFamily: wrenFonts.uiSemibold,
  },
  sectionHeader: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
    minHeight: 48,
  },
  sectionActions: { flexDirection: "row" },
  sectionAction: {
    alignItems: "center",
    borderRadius: wrenRadii.sm,
    justifyContent: "center",
    minHeight: 48,
    paddingHorizontal: wrenSpace[2],
  },
  sectionActionText: {
    color: wrenColors.gold,
    fontFamily: wrenFonts.uiSemibold,
    fontSize: 12,
  },
  balanceUnavailable: {
    ...wrenTextStyles.caption,
    color: wrenColors.warning,
  },
  cachedNote: {
    ...wrenTextStyles.caption,
    color: wrenColors.warning,
  },
  emptyNote: {
    ...wrenTextStyles.small,
    color: wrenColors.textMuted,
    marginTop: wrenSpace[3],
  },
  emptyAction: { minWidth: 136 },
  footerGroup: { gap: wrenSpace[2] },
  footnote: {
    ...wrenTextStyles.caption,
    color: wrenColors.textMuted,
  },
  modalRoot: {
    backgroundColor: "transparent",
    flex: 1,
    justifyContent: "flex-end",
  },
  modalBackdrop: {
    ...StyleSheet.absoluteFill,
    backgroundColor: "rgba(0, 0, 0, 0.65)",
  },
  sheet: {
    backgroundColor: wrenColors.panel,
    borderTopColor: wrenColors.borderSubtle,
    borderTopLeftRadius: wrenRadii.lg,
    borderTopRightRadius: wrenRadii.lg,
    borderTopWidth: 1,
    maxHeight: "86%",
    minHeight: 280,
    overflow: "hidden",
  },
  sheetHeader: {
    alignItems: "center",
    borderBottomColor: wrenColors.borderSubtle,
    borderBottomWidth: StyleSheet.hairlineWidth,
    flexDirection: "row",
    minHeight: 54,
    paddingHorizontal: wrenSpace[5],
  },
  sheetTitle: {
    ...wrenTextStyles.body,
    flex: 1,
    fontFamily: wrenFonts.uiSemibold,
  },
  sheetClose: {
    alignItems: "center",
    justifyContent: "center",
    minHeight: 48,
    minWidth: 48,
  },
  sheetCloseText: {
    ...wrenTextStyles.small,
    color: wrenColors.gold,
    fontFamily: wrenFonts.uiSemibold,
  },
  sheetContent: {
    gap: wrenSpace[3],
    padding: wrenSpace[5],
    paddingBottom: wrenSpace[8],
  },
  networkGroups: { gap: wrenSpace[4] },
  networkGroupBlock: { gap: wrenSpace[2] },
  networkGroup: { gap: wrenSpace[1] },
  networkOption: {
    alignItems: "center",
    borderRadius: wrenRadii.sm,
    flexDirection: "row",
    gap: wrenSpace[3],
    minHeight: 56,
    paddingHorizontal: wrenSpace[2],
    paddingVertical: wrenSpace[1],
  },
  networkOptionCopy: { flex: 1, minWidth: 0 },
  networkOptionTitle: {
    ...wrenTextStyles.small,
    color: wrenColors.textPrimary,
    fontFamily: wrenFonts.uiSemibold,
  },
  networkOptionDetail: {
    ...wrenTextStyles.caption,
    color: wrenColors.textMuted,
  },
  allNetworkMark: {
    alignItems: "center",
    height: 28,
    justifyContent: "center",
    width: 28,
  },
  sheetFeedback: {
    ...wrenTextStyles.caption,
    color: wrenColors.warning,
  },
});
