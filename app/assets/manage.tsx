import { useFocusEffect, useRouter } from "expo-router";
import { useSQLiteContext } from "expo-sqlite";
import { useCallback, useMemo, useRef, useState } from "react";
import {
  AppState,
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";

import {
  listCustomErc20DefinitionsInTransaction,
  type StoredCustomErc20Definition,
} from "../../src/adapters/sqlite/customErc20Definitions";
import { readEvmChainRegistryInTransaction } from "../../src/adapters/sqlite/chains";
import { subscribeToChainRegistry } from "../../src/application/chainRegistry";
import {
  ASSET_INVENTORY_SEARCH_MAX_LENGTH,
  assetInventoryResultStatus,
  filterAssetInventorySections,
} from "../../src/application/assetInventoryPresentation";
import { AssetBalanceRow } from "../../src/components/assets/AssetBalanceRow";
import { WrenButton } from "../../src/components/WrenButton";
import { WrenEmptyState } from "../../src/components/WrenEmptyState";
import { WrenInput } from "../../src/components/WrenInput";
import { WrenScreen } from "../../src/components/WrenScreen";
import { WrenStateView } from "../../src/components/WrenStateView";
import { useSingleNavigation } from "../../src/components/useSingleNavigation";
import type { EvmChainConfig } from "../../src/domain/chain";
import {
  wrenColors,
  wrenFonts,
  wrenRadii,
  wrenSpace,
  wrenTextStyles,
} from "../../src/design/wren";
import { networkPresentationName } from "../../src/design/networkPresentation";

const emptyTokensImage =
  require("../../assets/ui/empty-custom-tokens-v1.png") as number;

const compactAddress = (value: string) =>
  `${value.slice(0, 6)}…${value.slice(-4)}`;

interface LocalTokenManagementState {
  readonly records: readonly StoredCustomErc20Definition[];
  readonly chains: readonly EvmChainConfig[];
}

interface ManagedTokenRow {
  readonly key: string;
  readonly record: StoredCustomErc20Definition;
  readonly network: string;
  readonly searchTerms: readonly string[];
}

export default function ManageLocalTokensScreen() {
  const database = useSQLiteContext();
  const router = useRouter();
  const navigateOnce = useSingleNavigation();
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
      await database.withExclusiveTransactionAsync(async (transaction) => {
        const records = await listCustomErc20DefinitionsInTransaction(
          transaction,
        );
        const registry = await readEvmChainRegistryInTransaction(transaction);
        snapshot = { records, chains: registry.chains };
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

  useFocusEffect(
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
      onAppState(AppState.currentState);
      const unsubscribe = subscribeToChainRegistry(() => {
        if (focused.current && foreground.current) void load();
      });
      return () => {
        focused.current = false;
        foreground.current = false;
        generation.current += 1;
        subscription.remove();
        unsubscribe();
      };
    }, [load]),
  );

  const rows = useMemo<readonly ManagedTokenRow[]>(
    () =>
      Object.freeze(
        state?.records.map((record) => {
          const definition = record.observation.definition;
          const chain = state.chains.find(
            (candidate) => candidate.id === definition.chainId,
          );
          const network = chain
            ? `${networkPresentationName(chain.id, chain.name)}${chain.enabled ? "" : " · disabled"}`
            : definition.chainId;
          return Object.freeze({
            key: definition.assetId,
            record,
            network,
            searchTerms: Object.freeze([
              definition.name,
              definition.symbol,
              network,
              definition.contractAddress,
            ]),
          });
        }) ?? [],
      ),
    [state],
  );
  const filteredRows = useMemo(
    () =>
      filterAssetInventorySections(
        [Object.freeze({ key: "custom-tokens", data: rows })],
        query,
      )[0]?.data ?? [],
    [query, rows],
  );
  const resultStatus = assetInventoryResultStatus(
    filteredRows.length,
    rows.length,
    query,
    "token",
  );
  const addToken = useCallback(
    () => void navigateOnce("/assets/add"),
    [navigateOnce],
  );

  const renderRow = useCallback(
    ({ item }: Readonly<{ item: ManagedTokenRow }>) => {
      const definition = item.record.observation.definition;
      return (
        <AssetBalanceRow
          amount={definition.symbol}
          chainId={definition.chainId}
          contractAddress={definition.contractAddress}
          detail={compactAddress(definition.contractAddress)}
          name={definition.name}
          network={item.network}
          onPress={() =>
            navigateOnce({
              pathname: "/assets/[contractAddress]",
              params: {
                contractAddress: definition.contractAddress,
                chainId: definition.chainId,
              },
            })
          }
          symbol={definition.symbol}
          unverified
        />
      );
    },
    [navigateOnce],
  );

  return (
    <WrenScreen
      contentStyle={styles.screenContent}
      headerAction={
        <Pressable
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
      subtitle="Tokens you added, including disabled networks."
      title="Custom tokens"
    >
      <View style={styles.searchRow}>
        <View style={styles.searchInput}>
          <WrenInput
            autoCapitalize="none"
            autoCorrect={false}
            label="Search tokens"
            maxLength={ASSET_INVENTORY_SEARCH_MAX_LENGTH}
            onChangeText={setQuery}
            placeholder="Name, symbol, network, or contract"
            returnKeyType="search"
            value={query}
          />
        </View>
        <Pressable
          accessibilityLabel="Clear token search"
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
      {state ? (
        <Text accessibilityLiveRegion="polite" style={styles.resultStatus}>
          {resultStatus}
        </Text>
      ) : null}
      <FlatList
        contentContainerStyle={styles.listContent}
        data={filteredRows}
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
          ) : rows.length === 0 ? (
            <WrenEmptyState
              action={
                <WrenButton
                  label="Add token"
                  onPress={addToken}
                  style={styles.emptyAction}
                />
              }
              expanded
              image={emptyTokensImage}
              message="Add a contract to keep its token available in Wren."
              title="No custom tokens"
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
          rows.length > 0 ? (
            <Text style={styles.footnote}>
              Token labels are reported by their contracts through your
              configured RPC.
            </Text>
          ) : null
        }
        renderItem={renderRow}
        showsVerticalScrollIndicator={false}
        style={styles.list}
      />
    </WrenScreen>
  );
}

const styles = StyleSheet.create({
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
  resultStatus: { ...wrenTextStyles.caption, color: wrenColors.textMuted },
  list: { flex: 1 },
  listContent: { flexGrow: 1, paddingBottom: wrenSpace[12] },
  footnote: {
    ...wrenTextStyles.caption,
    color: wrenColors.textMuted,
    marginTop: wrenSpace[6],
  },
  emptyAction: { minWidth: 128 },
  pressed: { opacity: 0.62 },
  disabled: { opacity: 0.42 },
});
