import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { useSQLiteContext } from "expo-sqlite";
import {
  type ElementRef,
  type RefObject,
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
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  type ViewToken,
} from "react-native";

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
  selectActiveChain,
  type ChainRegistrySnapshot,
} from "../../src/application/chainRegistry";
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
import {
  NetworkScopeChooser,
} from "../../src/components/assets/NetworkScopeChooser";
import { nativeAuthorityCoordinator } from "../../src/application/nativeSecretAccounts";
import { useBalancePrivacyPresentation } from "../../src/components/assets/useBalancePrivacyPresentation";
import { WrenButton } from "../../src/components/WrenButton";
import { WrenEmptyState } from "../../src/components/WrenEmptyState";
import { WrenHeaderAction } from "../../src/components/WrenHeaderAction";
import { WrenIcon } from "../../src/components/WrenIcon";
import { WrenInput } from "../../src/components/WrenInput";
import { WrenScreen } from "../../src/components/WrenScreen";
import { WrenSheet } from "../../src/components/WrenSheet";
import {
  WrenFilmFrame,
  WrenSunkenWell,
} from "../../src/components/WrenSurface";
import { WrenStateView } from "../../src/components/WrenStateView";
import { useSingleAction } from "../../src/components/useSingleAction";
import { useSingleNavigation } from "../../src/components/useSingleNavigation";
import {
  wrenColors,
  wrenFonts,
  wrenPressedBevels,
  wrenRadii,
  wrenShadows,
  wrenSpace,
  wrenTactileBevels,
  wrenTextScale,
  wrenTextStyles,
} from "../../src/design/wren";
import { networkPresentationName } from "../../src/design/networkPresentation";
import { compactAddress } from "../../src/design/addressPresentation";
import type { AssetPortfolioPriceEntry } from "../../src/domain/assetPortfolioPrice";
import type { BalancePrivacyScope } from "../../src/domain/balancePrivacy";
import { isSendSupportedChain } from "../../src/domain/sendRouteAsset";

const emptyBalancesImage =
  require("../../assets/ui/wren-empty-balances-v2.png") as number;
type AssetScope = "all" | "network";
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

export default function AssetsScreen() {
  const database = useSQLiteContext();
  const router = useRouter();
  const navigateOnce = useSingleNavigation();
  const networkSelectorFlight = useSingleAction();
  const { scope: scopeParameter } = useLocalSearchParams<{
    scope?: string | string[];
  }>();
  const { fontScale, width } = useWindowDimensions();
  const stacked = fontScale >= wrenTextScale.large || width < 360;
  const scope: AssetScope = scopeParameter === "all" ? "all" : "network";
  const [networkSelectorOpen, setNetworkSelectorOpen] = useState(false);
  const [query, setQuery] = useState("");
  const accountLauncher = useRef<ElementRef<typeof Pressable>>(null);
  const networkLauncher = useRef<ElementRef<typeof Pressable>>(null);
  const accountFocusPending = useRef(false);
  const focusRestoreTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const visibleAssetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const visibleAssetGeneration = useRef(0);
  const chainRegistry = useChainRegistry(database);
  const assets = useAssetPortfolio(database, scope === "network");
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
    scope === "network",
  );
  const cachedEvidenceKind = assetPortfolioCachedEvidenceKind(
    assets.phase === "ready" ? assets.cached : false,
    (prices.phase === "ready" || prices.phase === "loading")
      ? prices.cached
      : false,
  );
  const refreshFailureKind = assetPortfolioCachedEvidenceKind(
    assets.phase === "ready" && assets.refreshFailed === true,
    (prices.phase === "ready" || prices.phase === "loading") &&
      prices.refreshFailed === true,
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

  const closeNetworkSelector = useCallback(() => {
    networkSelectorFlight.release();
    setNetworkSelectorOpen(false);
  }, [networkSelectorFlight]);

  const chooseAllNetworks = useCallback(() => {
    router.setParams({ scope: "all" });
    networkSelectorFlight.release();
    setNetworkSelectorOpen(false);
  }, [networkSelectorFlight, router]);

  const chooseNetworkScope = useCallback(
    async (chainId: ChainRegistrySnapshot["selected"]["id"]) => {
      try {
        if (
          chainRegistry.phase === "ready" &&
          chainRegistry.snapshot.selected.id !== chainId
        ) {
          await selectActiveChain(
            database,
            nativeAuthorityCoordinator,
            chainId,
          );
        }
        router.setParams({ scope: "" });
        networkSelectorFlight.release();
        setNetworkSelectorOpen(false);
      } catch {
        // The registry hook presents the authoritative unchanged state.
      }
    },
    [chainRegistry, database, networkSelectorFlight, router],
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
  const sendNative = useCallback(
    (chainId: string) =>
      void navigateOnce({
        pathname: "/send",
        params: { asset: "native", chainId },
      }),
    [navigateOnce],
  );
  const receiveNative = useCallback(
    (chainId: string) =>
      void navigateOnce({ pathname: "/receive", params: { chainId } }),
    [navigateOnce],
  );
  const renderAsset = useCallback(
    ({ item }: Readonly<{ item: AssetInventoryRow }>) => {
      const nativeCanSend =
        item.native &&
        visibleAccount?.type !== "watch" &&
        isSendSupportedChain(item.chainId);
      return (
        <AssetBalanceRow
          accessibilityHint={
            item.native
              ? nativeCanSend
                ? "Opens Send with this asset"
                : "Opens Receive on this network"
              : "Opens token details"
          }
        amount={item.amount}
        chainId={item.chainId}
        {...(item.contractAddress
          ? { contractAddress: item.contractAddress }
          : {})}
        name={item.name}
        native={item.native}
        network={item.network}
        showNetwork={scope === "all"}
        onPress={
          item.contractAddress
            ? () =>
                navigateOnce({
                  pathname: "/assets/[contractAddress]",
                  params: {
                    contractAddress: item.contractAddress as string,
                    chainId: item.chainId,
                  },
                })
            : () =>
                nativeCanSend
                  ? sendNative(item.chainId)
                  : receiveNative(item.chainId)
        }
        quote={item.quote}
        symbol={item.symbol}
        masked={privacy.accountValuesHidden}
        unverified={item.unverified}
        />
      );
    },
    [
      navigateOnce,
      privacy.accountValuesHidden,
      receiveNative,
      scope,
      sendNative,
      visibleAccount?.type,
    ],
  );

  const listEmptyComponent =
    scope === "all" ? (
      allAssets.phase === "loading" && !allPortfolio ? (
        <WrenStateView
          kind="loading"
          message="Loading balances for enabled networks."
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
        <WrenHeaderAction
          accessibilityLabel="Add token"
          label="Add token"
          onPress={addToken}
        />
      }
      onBack={goBack}
      scroll={false}
      subtitle="Balances and local tokens."
      title="Assets"
    >
      <WrenFilmFrame
        contentStyle={styles.inventoryFrameContent}
        seed={0}
        style={styles.inventoryFrame}
      >
        <WrenSunkenWell style={styles.inventoryWell}>
          <FlatList
            automaticallyAdjustKeyboardInsets
            contentContainerStyle={styles.listContent}
            data={filteredRows}
            ItemSeparatorComponent={AssetRowSeparator}
            keyboardShouldPersistTaps="handled"
            keyExtractor={(item) => item.key}
            ListEmptyComponent={listEmptyComponent}
            ListFooterComponent={
          inventoryLoaded && visibleAccount ? (
            <View style={styles.footerGroup}>
              {scope === "network" &&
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
              {scope === "network" && cachedEvidenceKind !== "none" ? (
                <Text
                  accessibilityLiveRegion="polite"
                  style={styles.cachedNote}
                >
                  {cachedEvidenceKind === "balances"
                    ? `Showing last known balances.${refreshFailureKind === "balances" || refreshFailureKind === "both" ? " Refresh failed." : ""}`
                    : cachedEvidenceKind === "prices"
                      ? `Showing last known prices.${refreshFailureKind === "prices" || refreshFailureKind === "both" ? " Refresh failed." : ""}`
                      : `Showing last known data.${refreshFailureKind !== "none" ? " Refresh failed." : ""}`}
                </Text>
              ) : null}
              {scope === "network" &&
              assets.phase === "ready" &&
              assets.refreshing &&
              cachedEvidenceKind === "none" ? (
                <Text accessibilityLiveRegion="polite" style={styles.cachedNote}>
                  Refreshing balances…
                </Text>
              ) : null}
              {scope === "all" && allAssets.phase === "loading" ? (
                <Text accessibilityLiveRegion="polite" style={styles.cachedNote}>
                  Refreshing balances…
                </Text>
              ) : null}
              {scope === "all" && allAssets.phase === "error" ? (
                <Text accessibilityRole="alert" style={styles.balanceUnavailable}>
                  Couldn’t refresh. Balances may be out of date.
                </Text>
              ) : null}
              {scope === "all" &&
              allAssets.phase === "ready" &&
              allAssets.stale ? (
                <Text
                  accessibilityLiveRegion="polite"
                  style={styles.cachedNote}
                >
                  Some balances are last known. Refresh did not cover them.
                </Text>
              ) : null}
              {scope === "all" &&
              allPrices.phase === "ready" &&
              allPrices.stale ? (
                <Text
                  accessibilityLiveRegion="polite"
                  style={styles.cachedNote}
                >
                  Showing last known prices. Refresh failed.
                </Text>
              ) : null}
              <Text style={styles.footnote}>
                {scope === "all"
                  ? "Enabled-network balances · prices by DefiLlama."
                  : "Network balances · prices by DefiLlama."}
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
                  pressed && styles.selectorPressed,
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
                      : "Choose account"}
                  </Text>
                </View>
              </Pressable>
              <Pressable
                ref={networkLauncher}
                accessibilityHint="Choose one enabled network or show all"
                accessibilityLabel={
                  scope === "all"
                    ? "Network scope, All networks"
                    : `Network scope, ${networkName}`
                }
                accessibilityRole="button"
                accessibilityState={{
                  busy: chainRegistry.phase === "loading",
                }}
                onPress={() =>
                  networkSelectorFlight.run(() => {
                    setNetworkSelectorOpen(true);
                  })
                }
                style={({ pressed }) => [
                  styles.selector,
                  stacked && styles.selectorStacked,
                  pressed && styles.selectorPressed,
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
            {inventoryLoaded && query.trim().length > 0 ? (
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
        </WrenSunkenWell>
      </WrenFilmFrame>

      <NetworkScopeModal
        error={
          chainRegistry.phase === "error" ? chainRegistry.message : undefined
        }
        onChooseAll={chooseAllNetworks}
        onChooseChain={(chain) => void chooseNetworkScope(chain.id)}
        onClose={closeNetworkSelector}
        onShown={networkSelectorFlight.release}
        onManage={() => {
          networkSelectorFlight.release();
          setNetworkSelectorOpen(false);
          navigateOnce("/networks");
        }}
        onRetry={() => void chainRegistry.refresh()}
        restoreFocusRef={networkLauncher}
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

function AssetRowSeparator() {
  return <View style={styles.assetRowSeparator} />;
}

function NetworkScopeModal({
  error,
  onChooseAll,
  onChooseChain,
  onClose,
  onManage,
  onRetry,
  onShown,
  restoreFocusRef,
  scope,
  snapshot,
  visible,
}: Readonly<{
  error: string | undefined;
  onChooseAll: () => void;
  onChooseChain: (chain: ChainRegistrySnapshot["chains"][number]) => void;
  onClose: () => void;
  onManage: () => void;
  onRetry: () => void;
  onShown: () => void;
  restoreFocusRef: RefObject<ElementRef<typeof Pressable> | null>;
  scope: AssetScope;
  snapshot: ChainRegistrySnapshot | undefined;
  visible: boolean;
}>) {
  return (
    <WrenSheet
      onClose={onClose}
      onShown={onShown}
      restoreFocusRef={restoreFocusRef}
      title="Network scope"
      visible={visible}
    >
      {snapshot ? (
        <NetworkScopeChooser
          chains={snapshot.chains}
          onChooseAll={onChooseAll}
          onChooseChain={onChooseChain}
          scope={scope === "all" ? "all" : snapshot.selected.id}
        />
      ) : (
        <WrenStateView
          {...(error ? { actionLabel: "Try again", onAction: onRetry } : {})}
          icon="network"
          kind={error ? "error" : "loading"}
          message={error ?? "Loading enabled networks on this device…"}
          title={error ? "Networks unavailable" : "Loading networks…"}
        />
      )}
      <WrenButton
        label="Manage networks"
        onPress={onManage}
        variant="secondary"
      />
    </WrenSheet>
  );
}

const styles = StyleSheet.create({
  pressed: { opacity: 0.62 },
  disabled: { opacity: 0.48 },
  screenContent: { flex: 1, paddingBottom: 0 },
  listContent: {
    flexGrow: 1,
    paddingBottom: wrenSpace[12],
  },
  list: { flex: 1 },
  inventoryFrame: { flex: 1 },
  inventoryFrameContent: { flex: 1 },
  inventoryWell: { flex: 1 },
  listHeader: { gap: wrenSpace[3], padding: wrenSpace[2] },
  assetRowSeparator: { height: wrenSpace[1] },
  selectorRow: {
    alignItems: "stretch",
    flexDirection: "row",
    gap: wrenSpace[2],
  },
  selectorRowStacked: { flexDirection: "column" },
  selector: {
    ...wrenShadows.control,
    ...wrenTactileBevels.neutral,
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
  selectorPressed: {
    ...wrenPressedBevels.neutral,
    backgroundColor: wrenColors.active,
    elevation: 0,
  },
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
  footerGroup: { gap: wrenSpace[2], padding: wrenSpace[2] },
  footnote: {
    ...wrenTextStyles.caption,
    color: wrenColors.textMuted,
  },
});
