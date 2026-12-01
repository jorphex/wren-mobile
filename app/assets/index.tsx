import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import {
  type ComponentRef,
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
  View,
  type ViewToken,
} from "react-native";

import { usePublicDatabase } from "../../src/components/PublicDatabaseProvider";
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
import type { Eip155ChainId } from "../../src/domain/chain";
import { useBalancePrivacyPresentation } from "../../src/components/assets/useBalancePrivacyPresentation";
import { WrenButton } from "../../src/components/WrenButton";
import { WrenEmptyState } from "../../src/components/WrenEmptyState";
import { WrenFilmFrame } from "../../src/components/WrenSurface";
import { WrenIcon } from "../../src/components/WrenIcon";
import { WrenInput } from "../../src/components/WrenInput";
import { WrenScreen } from "../../src/components/WrenScreen";
import {
  WrenSelectionGroup,
  WrenSelectionOption,
} from "../../src/components/WrenSelection";
import { WrenStateView } from "../../src/components/WrenStateView";
import { useSingleAction } from "../../src/components/useSingleAction";
import { useSingleNavigation } from "../../src/components/useSingleNavigation";
import {
  useWrenLargeTextLayout,
  wrenColors,
  wrenFonts,
  wrenRadii,
  wrenSpace,
  wrenTextStyles,
} from "../../src/design/wren";
import { compactAddress } from "../../src/design/addressPresentation";
import { networkPresentationName } from "../../src/design/networkPresentation";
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
  const largeText = useWrenLargeTextLayout();
  const database = usePublicDatabase();
  const router = useRouter();
  const navigateOnce = useSingleNavigation();
  const networkSelectorFlight = useSingleAction();
  const { chainId: chainParameter, scope: scopeParameter } =
    useLocalSearchParams<{
      chainId?: string | string[];
      scope?: string | string[];
    }>();
  const scope: AssetScope = scopeParameter === "all" ? "all" : "network";
  const [query, setQuery] = useState("");
  const accountLauncher = useRef<ComponentRef<typeof Pressable>>(null);
  const accountFocusPending = useRef(false);
  const focusRestoreTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const visibleAssetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const visibleAssetGeneration = useRef(0);
  const chainRegistry = useChainRegistry(database);
  const chainSnapshot =
    chainRegistry.phase === "ready" ? chainRegistry.snapshot : undefined;
  const viewChain =
    chainSnapshot?.chains.find(
      ({ id, enabled }) => enabled && id === chainParameter,
    ) ?? chainSnapshot?.selected;
  const assets = useAssetPortfolio(
    database,
    scope === "network" && viewChain !== undefined,
    viewChain?.id,
  );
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
    prices.phase === "ready" || prices.phase === "loading"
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
        priceSnapshot?.chains.flatMap((chain) => [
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
    () => new Set(prices.phase === "loading" ? prices.requestedAssetIds : []),
    [prices],
  );
  const requestedAllPriceAssetIds = useMemo(
    () =>
      new Set(allPrices.phase === "loading" ? allPrices.requestedAssetIds : []),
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
    return result;
  }, [allPrices]);
  const networkName = viewChain
    ? networkPresentationName(viewChain.id, viewChain.name)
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

  const chooseAllNetworks = useCallback(() => {
    router.setParams({ scope: "all" });
    networkSelectorFlight.release();
  }, [networkSelectorFlight, router]);

  const chooseNetworkScope = useCallback(
    (chainId: Eip155ChainId) => {
      router.setParams({ chainId, scope: "" });
      networkSelectorFlight.release();
    },
    [networkSelectorFlight, router],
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
        .flatMap((item) =>
          item.isViewable && item.item ? [item.item.key] : [],
        )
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
    scope === "all" ? Boolean(allPortfolio) : assets.phase === "ready";
  const inventoryStatus =
    scope === "all"
      ? allAssets.phase === "error"
        ? "Couldn’t refresh every balance. Last known values remain visible."
        : (allAssets.phase === "ready" && allAssets.stale) ||
            (allPrices.phase === "ready" && allPrices.stale)
          ? "Some values are last known."
          : balancesUnavailable
            ? "Some balances are unavailable."
            : allAssets.phase === "loading"
              ? "Refreshing balances…"
              : undefined
      : refreshFailureKind !== "none"
        ? "Refresh failed. Last known values remain visible."
        : cachedEvidenceKind !== "none"
          ? "Showing last known values."
          : balancesUnavailable
            ? "Some balances are unavailable."
            : assets.phase === "ready" && assets.refreshing
              ? "Refreshing balances…"
              : undefined;
  const inventoryStatusIsWarning =
    balancesUnavailable ||
    refreshFailureKind !== "none" ||
    allAssets.phase === "error" ||
    (allAssets.phase === "ready" && allAssets.stale) ||
    (allPrices.phase === "ready" && allPrices.stale);
  const addToken = useCallback(
    () =>
      void navigateOnce({
        pathname: "/assets/add",
        params:
          scope === "network" && viewChain ? { chainId: viewChain.id } : {},
      }),
    [navigateOnce, scope, viewChain],
  );
  const findHeldTokens = useCallback(
    () =>
      void navigateOnce({
        pathname: "/assets/find",
        params:
          scope === "network" && viewChain ? { chainId: viewChain.id } : {},
      }),
    [navigateOnce, scope, viewChain],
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
          presentation="wallet"
          identityDetail={
            item.contractAddress
              ? `${scope === "all" ? `${item.network} · ` : ""}${compactAddress(item.contractAddress)}`
              : `${item.network} · native`
          }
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
          action={
            <WrenButton
              label="Add account"
              onPress={openAccounts}
              ref={accountLauncher}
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
            ref={accountLauncher}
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
  const listFooterComponent =
    inventoryLoaded && visibleAccount ? (
      <View>
        {scope === "network" &&
        query.trim().length === 0 &&
        assets.phase === "ready" &&
        assets.portfolio.tokens.length === 0 ? (
          <Text style={styles.emptyNote}>No tokens yet.</Text>
        ) : null}
        <Pressable
          accessibilityLabel="Add token"
          accessibilityRole="button"
          onPress={addToken}
          style={({ pressed }) => [
            styles.addTokenRow,
            pressed && styles.pressed,
          ]}
        >
          <Text style={styles.addTokenText}>Add token</Text>
          <WrenIcon
            color={wrenColors.textMuted}
            name="chevron-right"
            size={18}
          />
        </Pressable>
        <Pressable
          accessibilityRole="button"
          onPress={findHeldTokens}
          style={({ pressed }) => [
            styles.addTokenRow,
            pressed && styles.pressed,
          ]}
        >
          <Text style={styles.addTokenText}>Find held tokens</Text>
          <WrenIcon
            color={wrenColors.textMuted}
            name="chevron-right"
            size={18}
          />
        </Pressable>
        {inventoryStatus ? (
          <Text
            accessibilityLiveRegion="polite"
            {...(inventoryStatusIsWarning
              ? { accessibilityRole: "alert" as const }
              : {})}
            style={
              inventoryStatusIsWarning
                ? styles.balanceUnavailable
                : styles.cachedNote
            }
          >
            {inventoryStatus}
          </Text>
        ) : null}
        <Text style={styles.footnote}>
          {scope === "all"
            ? "Enabled-network balances · unverified prices from DefiLlama and GeckoTerminal."
            : "Balances are checked against the configured RPC · unverified prices from DefiLlama and GeckoTerminal."}
        </Text>
      </View>
    ) : null;

  return (
    <WrenScreen
      contentStyle={styles.screenContent}
      onBack={goBack}
      scroll={false}
      title="Tokens"
    >
      <View style={styles.screenStack}>
        <View style={styles.listHeader}>
          <View style={styles.searchRow}>
            <View style={styles.searchInput}>
              <WrenInput
                autoCapitalize="none"
                autoCorrect={false}
                label="Search assets"
                labelVisible={false}
                maxLength={ASSET_INVENTORY_SEARCH_MAX_LENGTH}
                onChangeText={setQuery}
                placeholder="Name or symbol"
                valueRole="technical"
                leadingIcon="search"
                returnKeyType="search"
                value={query}
              />
            </View>
            {query.length > 0 ? (
              <Pressable
                accessibilityLabel="Clear asset search"
                accessibilityRole="button"
                onPress={() => setQuery("")}
                style={({ pressed }) => [
                  styles.clearAction,
                  pressed && styles.pressed,
                ]}
              >
                <Text style={styles.clearActionText}>Clear</Text>
              </Pressable>
            ) : null}
          </View>
          {chainRegistry.phase === "error" ? (
            <WrenStateView
              actionLabel="Try again"
              kind="error"
              message={chainRegistry.message}
              onAction={() => void chainRegistry.refresh()}
              title="Networks unavailable"
            />
          ) : chainSnapshot ? (
            <WrenSelectionGroup style={styles.networkFilters}>
              <WrenSelectionOption
                compact
                label="All networks"
                onPress={() => networkSelectorFlight.run(chooseAllNetworks)}
                selected={scope === "all"}
                style={[
                  styles.networkFilter,
                  styles.networkFilterAll,
                  largeText && styles.networkFilterLarge,
                ]}
              />
              {chainSnapshot.chains
                .filter((chain) => chain.enabled)
                .map((chain) => {
                  const label = networkPresentationName(chain.id, chain.name);
                  return (
                    <WrenSelectionOption
                      compact
                      key={chain.id}
                      label={label}
                      onPress={() =>
                        networkSelectorFlight.run(() =>
                          chooseNetworkScope(chain.id),
                        )
                      }
                      selected={
                        scope === "network" && viewChain?.id === chain.id
                      }
                      style={[
                        styles.networkFilter,
                        largeText && styles.networkFilterLarge,
                      ]}
                    />
                  );
                })}
            </WrenSelectionGroup>
          ) : null}
          {inventoryLoaded && query.trim().length > 0 ? (
            <Text accessibilityLiveRegion="polite" style={styles.resultStatus}>
              {resultStatus}
            </Text>
          ) : null}
        </View>
        <WrenFilmFrame
          contentStyle={styles.listCardContent}
          style={styles.listCard}
        >
          <FlatList
            automaticallyAdjustKeyboardInsets
            contentContainerStyle={styles.listContent}
            data={filteredRows}
            ItemSeparatorComponent={AssetRowSeparator}
            keyboardShouldPersistTaps="handled"
            keyExtractor={(item) => item.key}
            ListEmptyComponent={listEmptyComponent}
            ListFooterComponent={listFooterComponent}
            ListHeaderComponent={
              <View style={styles.sectionHeader}>
                <AssetSectionLabel>Tokens</AssetSectionLabel>
                <View style={styles.sectionActions}>
                  <Pressable
                    accessibilityLabel="Manage custom tokens"
                    accessibilityRole="button"
                    hitSlop={4}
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
        </WrenFilmFrame>
      </View>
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
        accessibilityLabel: `${presentation.unitPrice} unit price, ${presentation.changePercent} over 24 hours, ${presentation.holdingValue} position value. Unverified ${entry.source === "geckoterminal" ? "GeckoTerminal" : "DefiLlama"} quote`,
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
      accessibilityLabel: loading ? "Quote loading" : "Quote unavailable",
    }),
    totalUsdMicros: undefined,
  });
}

function AssetRowSeparator() {
  return <View style={styles.assetRowSeparator} />;
}

const styles = StyleSheet.create({
  pressed: { opacity: 0.62 },
  disabled: { opacity: 0.48 },
  screenContent: { flex: 1, paddingBottom: 0 },
  listContent: {
    paddingBottom: 0,
  },
  list: { flexGrow: 0, flexShrink: 1 },
  screenStack: { flex: 1, gap: wrenSpace[2] },
  listCard: { flexShrink: 1 },
  listCardContent: { flexShrink: 1 },
  listHeader: { gap: wrenSpace[3], padding: wrenSpace[2] },
  assetRowSeparator: {
    backgroundColor: wrenColors.separator,
    height: 1,
  },
  networkFilters: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: wrenSpace[2],
  },
  networkFilter: { flexGrow: 0, minWidth: 84 },
  networkFilterAll: { minWidth: 112 },
  networkFilterLarge: { flexBasis: "45%", flexGrow: 1 },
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
    minHeight: 40,
    paddingHorizontal: wrenSpace[3],
  },
  sectionActions: { flexDirection: "row" },
  sectionAction: {
    alignItems: "center",
    borderRadius: wrenRadii.sm,
    justifyContent: "center",
    minHeight: 40,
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
    paddingHorizontal: wrenSpace[3],
  },
  cachedNote: {
    ...wrenTextStyles.caption,
    color: wrenColors.warning,
    paddingHorizontal: wrenSpace[3],
  },
  emptyNote: {
    ...wrenTextStyles.small,
    color: wrenColors.textMuted,
    paddingHorizontal: wrenSpace[3],
  },
  emptyAction: { minWidth: 136 },
  addTokenRow: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
    minHeight: 52,
    borderTopColor: wrenColors.separator,
    borderTopWidth: 1,
    paddingHorizontal: wrenSpace[3],
  },
  addTokenText: {
    ...wrenTextStyles.small,
    color: wrenColors.textMuted,
  },
  footnote: {
    ...wrenTextStyles.caption,
    color: wrenColors.textMuted,
    borderTopColor: wrenColors.separator,
    borderTopWidth: 1,
    paddingBottom: wrenSpace[3],
    paddingHorizontal: wrenSpace[3],
    paddingTop: wrenSpace[2],
  },
});
