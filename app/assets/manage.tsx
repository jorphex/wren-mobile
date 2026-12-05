import { useRouter } from "expo-router";
import { useCallback, useMemo, useRef, useState } from "react";
import {
  AppState,
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";

import { usePublicDatabase } from "../../src/components/PublicDatabaseProvider";
import {
  listCustomErc20DefinitionsInTransaction,
  type StoredCustomErc20Definition,
} from "../../src/adapters/sqlite/customErc20Definitions";
import { listHiddenBalanceAssets } from "../../src/adapters/sqlite/balancePrivacyPreferences";
import { readEvmChainRegistryInTransaction } from "../../src/adapters/sqlite/chains";
import {
  readAccountRegistry,
  subscribeToAccountRegistry,
} from "../../src/application/accountRegistry";
import { subscribeToChainRegistry } from "../../src/application/chainRegistry";
import {
  ASSET_INVENTORY_SEARCH_MAX_LENGTH,
  filterAssetInventorySections,
} from "../../src/application/assetInventoryPresentation";
import { AssetBalanceRow } from "../../src/components/assets/AssetBalanceRow";
import { useBalancePrivacyPresentation } from "../../src/components/assets/useBalancePrivacyPresentation";
import { WrenButton } from "../../src/components/WrenButton";
import { WrenEmptyState } from "../../src/components/WrenEmptyState";
import { WrenHeaderAction } from "../../src/components/WrenHeaderAction";
import { WrenInput } from "../../src/components/WrenInput";
import { WrenScreen } from "../../src/components/WrenScreen";
import { WrenStateView } from "../../src/components/WrenStateView";
import { WrenFilmFrame } from "../../src/components/WrenSurface";
import { useSingleNavigation } from "../../src/components/useSingleNavigation";
import { useWrenFocusEffect } from "../../src/components/useWrenFocusEffect";
import type { EvmChainConfig } from "../../src/domain/chain";
import {
  revalidateBalancePrivacyScope,
  type BalancePrivacyScope,
} from "../../src/domain/balancePrivacy";
import { findReviewedTokenCatalogEntry } from "../../src/domain/reviewedTokenCatalog";
import {
  wrenColors,
  wrenFonts,
  wrenRadii,
  wrenSpace,
  wrenTextStyles,
  useWrenLargeTextLayout,
} from "../../src/design/wren";
import { networkPresentationName } from "../../src/design/networkPresentation";
import { compactAddress } from "../../src/design/addressPresentation";

const emptyTokensImage =
  require("../../assets/ui/wren-empty-balances-v2.png") as number;

interface LocalTokenManagementState {
  readonly accountId: string | undefined;
  readonly records: readonly StoredCustomErc20Definition[];
  readonly chains: readonly EvmChainConfig[];
  readonly hiddenScopes: readonly BalancePrivacyScope[];
}

interface ManagedTokenRow {
  readonly key: string;
  readonly record: StoredCustomErc20Definition | undefined;
  readonly scope: BalancePrivacyScope;
  readonly hidden: boolean;
  readonly contractAddress: string;
  readonly chainId: EvmChainConfig["id"];
  readonly name: string;
  readonly symbol: string;
  readonly detailAvailable: boolean;
  readonly network: string;
  readonly searchTerms: readonly string[];
}

function ManagedTokenSeparator() {
  return <View style={styles.rowSeparator} />;
}

export default function ManageLocalTokensScreen() {
  const database = usePublicDatabase();
  const router = useRouter();
  const navigateOnce = useSingleNavigation();
  const largeText = useWrenLargeTextLayout();
  const [state, setState] = useState<LocalTokenManagementState>();
  const [message, setMessage] = useState<string>();
  const [query, setQuery] = useState("");
  const generation = useRef(0);
  const focused = useRef(false);
  const foreground = useRef(false);
  const goBack = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace("/assets");
  }, [router]);

  const load = useCallback(async () => {
    const requestGeneration = ++generation.current;
    setState(undefined);
    setMessage(undefined);
    try {
      let snapshot: LocalTokenManagementState | undefined;
      const accountRegistry = await readAccountRegistry(database);
      const hiddenScopes = accountRegistry.selected
        ? await listHiddenBalanceAssets(database, accountRegistry.selected.id)
        : [];
      await database.withExclusiveTransactionAsync(async (transaction) => {
        const records =
          await listCustomErc20DefinitionsInTransaction(transaction);
        const registry = await readEvmChainRegistryInTransaction(transaction);
        snapshot = {
          accountId: accountRegistry.selected?.id,
          records,
          chains: registry.chains,
          hiddenScopes,
        };
      });
      if (
        !focused.current ||
        !foreground.current ||
        requestGeneration !== generation.current ||
        !snapshot
      ) {
        return;
      }
      setState(snapshot);
    } catch {
      if (
        !focused.current ||
        !foreground.current ||
        requestGeneration !== generation.current
      ) {
        return;
      }
      setState(undefined);
      setMessage("Local tokens could not be loaded.");
    }
  }, [database]);

  useWrenFocusEffect(
    useCallback(() => {
      focused.current = true;
      const onAppState = (nextState: string) => {
        foreground.current = nextState === "active";
        generation.current += 1;
        if (!foreground.current) {
          setState(undefined);
          setMessage(undefined);
          return;
        }
        void load();
      };
      const subscription = AppState.addEventListener("change", onAppState);
      const unsubscribe = subscribeToChainRegistry(() => {
        if (focused.current && foreground.current) void load();
      });
      const unsubscribeAccount = subscribeToAccountRegistry(() => {
        if (focused.current && foreground.current) void load();
      });
      // Install authority listeners before the initial sample so a registry
      // mutation cannot land between the first read and subscription.
      onAppState(AppState.currentState);
      return () => {
        focused.current = false;
        foreground.current = false;
        generation.current += 1;
        subscription.remove();
        unsubscribe();
        unsubscribeAccount();
      };
    }, [load]),
  );

  const chainsById = useMemo(
    () => new Map((state?.chains ?? []).map((chain) => [chain.id, chain])),
    [state],
  );
  const recordsByAssetId = useMemo(
    () =>
      new Map(
        (state?.records ?? []).map((record) => [
          record.observation.definition.assetId,
          record,
        ]),
      ),
    [state],
  );

  const rows = useMemo<readonly ManagedTokenRow[]>(
    () =>
      Object.freeze(
        state?.accountId
          ? state.records.map((record) => {
              const definition = record.observation.definition;
              const chain = chainsById.get(definition.chainId);
              const network = chain
                ? `${networkPresentationName(chain.id, chain.name)}${chain.enabled ? "" : " · disabled"}`
                : definition.chainId;
              return Object.freeze({
                key: definition.assetId,
                record,
                scope: revalidateBalancePrivacyScope({
                  accountId: state.accountId,
                  chainId: definition.chainId,
                  assetId: definition.assetId,
                }),
                hidden: false,
                chainId: definition.chainId,
                contractAddress: definition.contractAddress,
                name: definition.name,
                symbol: definition.symbol,
                detailAvailable: true,
                network,
                searchTerms: Object.freeze([
                  definition.name,
                  definition.symbol,
                  network,
                  definition.contractAddress,
                ]),
              });
            })
          : [],
      ),
    [chainsById, state],
  );
  const privacyScopes = useMemo<readonly BalancePrivacyScope[]>(
    () =>
      state ? [...state.hiddenScopes, ...rows.map((row) => row.scope)] : [],
    [rows, state],
  );
  const privacy = useBalancePrivacyPresentation(database, privacyScopes);
  const hiddenRows = useMemo<readonly ManagedTokenRow[]>(
    () =>
      Object.freeze(
        (state?.hiddenScopes ?? [])
          .filter((scope) => privacy.hiddenAssetIds.has(scope.assetId))
          .map((scope) => {
            const record = recordsByAssetId.get(scope.assetId);
            const definition = record?.observation.definition;
            const chain = chainsById.get(scope.chainId);
            const contractAddress =
              definition?.contractAddress ??
              scope.assetId.slice(scope.assetId.lastIndexOf(":") + 1);
            const catalog = definition
              ? undefined
              : findReviewedTokenCatalogEntry(scope.chainId, contractAddress);
            const catalogDefinition = catalog?.definition;
            const network = chain
              ? networkPresentationName(chain.id, chain.name)
              : "Unavailable network";
            return Object.freeze({
              key: scope.assetId,
              record,
              scope,
              hidden: true,
              chainId: scope.chainId,
              contractAddress,
              name:
                definition?.name ?? catalogDefinition?.name ?? "Hidden token",
              symbol:
                definition?.symbol ??
                catalogDefinition?.symbol ??
                "Unknown token",
              detailAvailable: Boolean(record || catalog),
              network,
              searchTerms: Object.freeze([
                definition?.name ?? catalogDefinition?.name ?? "Hidden token",
                definition?.symbol ??
                  catalogDefinition?.symbol ??
                  "Unknown token",
                network,
                contractAddress,
              ]),
            });
          }),
      ),
    [chainsById, privacy.hiddenAssetIds, recordsByAssetId, state],
  );
  const addedRows = useMemo(
    () => rows.filter((row) => !privacy.hiddenAssetIds.has(row.scope.assetId)),
    [privacy.hiddenAssetIds, rows],
  );
  const filteredRows = useMemo(
    () =>
      filterAssetInventorySections(
        [
          Object.freeze({
            key: "custom-tokens",
            data: [...addedRows, ...hiddenRows],
          }),
        ],
        query,
      )[0]?.data ?? [],
    [addedRows, hiddenRows, query],
  );
  const inventoryFillsViewport = filteredRows.length >= (largeText ? 4 : 7);
  const addToken = useCallback(
    () => void navigateOnce("/assets/add"),
    [navigateOnce],
  );

  const renderRow = useCallback(
    ({ item, index }: Readonly<{ item: ManagedTokenRow; index: number }>) => {
      const startsHidden = item.hidden && !filteredRows[index - 1]?.hidden;
      return (
        <View>
          {index === 0 && !item.hidden ? (
            <Text style={styles.sectionLabel}>Added by you</Text>
          ) : null}
          {startsHidden ? (
            <Text style={styles.sectionLabel}>Hidden</Text>
          ) : null}
          <View style={styles.rowGroup}>
            <AssetBalanceRow
              chainId={item.chainId}
              contractAddress={item.contractAddress}
              identityDetail={`${item.symbol} · ${compactAddress(item.contractAddress)}`}
              name={item.name}
              network={item.network}
              {...(item.detailAvailable
                ? {
                    onPress: () => {
                      void navigateOnce({
                        pathname: "/assets/[contractAddress]",
                        params: {
                          contractAddress: item.contractAddress,
                          chainId: item.chainId,
                        },
                      });
                    },
                  }
                : {})}
              symbol={item.symbol}
              unverified={item.record !== undefined}
            />
            {item.hidden ? (
              <WrenButton
                busy={privacy.saving}
                busyLabel="Saving…"
                label="Show"
                onPress={() => void privacy.setAssetHidden(item.scope, false)}
                variant="secondary"
              />
            ) : null}
          </View>
        </View>
      );
    },
    [filteredRows, navigateOnce, privacy],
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
      title="Manage tokens"
    >
      <View style={styles.searchRow}>
        <View style={styles.searchInput}>
          <WrenInput
            autoCapitalize="none"
            autoCorrect={false}
            label="Search tokens"
            accessibilityHint="Search by name, symbol, network, or contract"
            labelVisible={false}
            leadingIcon="search"
            valueRole="technical"
            maxLength={ASSET_INVENTORY_SEARCH_MAX_LENGTH}
            onChangeText={setQuery}
            placeholder="Search tokens"
            returnKeyType="search"
            value={query}
          />
        </View>
        {query.length > 0 ? (
          <Pressable
            accessibilityLabel="Clear token search"
            accessibilityRole="button"
            onPress={() => setQuery("")}
            style={({ pressed }) => [
              styles.clearAction,
              pressed && styles.pressed,
            ]}
          >
            <Text style={styles.clearActionText}>Clear</Text>
          </Pressable>
        ) : (
          <View accessibilityElementsHidden style={styles.clearAction} />
        )}
      </View>
      {privacy.error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {privacy.error}
        </Text>
      ) : null}
      <WrenFilmFrame
        contentStyle={
          inventoryFillsViewport ? styles.inventoryFrame : undefined
        }
        style={inventoryFillsViewport ? styles.inventoryCard : undefined}
      >
        <FlatList
          contentContainerStyle={styles.listContent}
          data={filteredRows}
          ItemSeparatorComponent={ManagedTokenSeparator}
          keyboardShouldPersistTaps="handled"
          keyExtractor={(item) => item.key}
          ListEmptyComponent={
            !state && !message ? (
              <WrenStateView
                kind="loading"
                message="Reading validated local token records."
                title="Loading tokens…"
              />
            ) : message ? (
              <WrenStateView
                actionLabel="Try again"
                kind="error"
                message={message}
                onAction={() => void load()}
                title="Tokens unavailable"
              />
            ) : addedRows.length + hiddenRows.length === 0 ? (
              <WrenEmptyState
                image={emptyTokensImage}
                message="Tokens you add or hide appear here."
                title="No tokens to manage"
              />
            ) : (
              <WrenStateView
                kind="empty"
                message="Try a different name, symbol, network, or contract."
                title="No matching tokens"
              />
            )
          }
          ListFooterComponent={
            addedRows.length + hiddenRows.length > 0 ? (
              <View style={styles.footer}>
                <Text style={styles.footnote}>
                  Token labels are reported by their contracts through your
                  configured RPC.
                </Text>
              </View>
            ) : null
          }
          renderItem={renderRow}
          showsVerticalScrollIndicator={false}
          style={inventoryFillsViewport ? styles.list : undefined}
        />
      </WrenFilmFrame>
    </WrenScreen>
  );
}

const styles = StyleSheet.create({
  screenContent: { flex: 1, paddingBottom: 0 },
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
  error: { ...wrenTextStyles.small, color: wrenColors.danger },
  list: { flex: 1 },
  inventoryCard: { flex: 1 },
  inventoryFrame: { flex: 1 },
  listContent: { flexGrow: 1, paddingBottom: wrenSpace[3] },
  rowSeparator: { backgroundColor: wrenColors.separator, height: 1 },
  footnote: {
    ...wrenTextStyles.caption,
    color: wrenColors.textMuted,
  },
  footer: {
    gap: wrenSpace[2],
    paddingHorizontal: 14,
    paddingTop: wrenSpace[3],
  },
  sectionLabel: {
    fontFamily: wrenFonts.uiHeadingSemibold,
    fontSize: 14,
    lineHeight: 20,
    color: wrenColors.textSecondary,
    letterSpacing: 0.1,
    paddingHorizontal: 14,
    paddingTop: wrenSpace[3],
  },
  rowGroup: { gap: wrenSpace[2] },
  emptyAction: { minWidth: 128 },
  disabled: { opacity: 0.42 },
  pressed: { opacity: 0.62 },
});
