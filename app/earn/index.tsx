import { useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { RefreshControl, StyleSheet, View } from "react-native";

import {
  EarnAccountSelector,
  EarnNotice,
  EarnSection,
  EarnVaultRow,
} from "../../src/components/earn/EarnPrimitives";
import { useEarnCatalog } from "../../src/components/earn/useEarnCatalog";
import { WrenScreen } from "../../src/components/WrenScreen";
import {
  WrenSelectionGroup,
  WrenSelectionOption,
} from "../../src/components/WrenSelection";
import { WrenStateView } from "../../src/components/WrenStateView";
import { useSingleNavigation } from "../../src/components/useSingleNavigation";
import {
  useWrenLargeTextLayout,
  wrenColors,
  wrenSpace,
} from "../../src/design/wren";

export default function EarnOverviewScreen() {
  return <EarnOverview presentation="route" />;
}

export function EarnOverview({
  presentation,
}: Readonly<{ presentation: "route" | "tab" }>) {
  const router = useRouter();
  const largeText = useWrenLargeTextLayout();
  const navigateOnce = useSingleNavigation();
  const catalog = useEarnCatalog();
  const refreshing =
    catalog.phase === "loading" || catalog.metadataPhase === "loading";
  const [pullRefreshing, setPullRefreshing] = useState(false);
  const [chainFilter, setChainFilter] = useState<string>("all");
  useEffect(() => {
    if (refreshing || !pullRefreshing) return;
    const frame = requestAnimationFrame(() => setPullRefreshing(false));
    return () => cancelAnimationFrame(frame);
  }, [pullRefreshing, refreshing]);
  const leaveEarn = () => {
    if (router.canGoBack()) router.back();
    else router.replace("/");
  };

  return (
    <WrenScreen
      {...(presentation === "route" ? { onBack: leaveEarn } : {})}
      presentation={presentation}
      refreshControl={
        <RefreshControl
          colors={[wrenColors.gold]}
          onRefresh={() => {
            setPullRefreshing(true);
            catalog.refresh();
          }}
          progressBackgroundColor={wrenColors.panel}
          refreshing={pullRefreshing && refreshing}
          tintColor={wrenColors.gold}
        />
      }
      title="Earn"
    >
      {catalog.phase === "error" ? (
        <WrenStateView
          actionLabel="Try again"
          kind="error"
          message={catalog.message ?? "Could not load Earn."}
          onAction={catalog.refresh}
          title="Earn is unavailable"
        />
      ) : catalog.phase === "loading" || !catalog.view ? (
        <WrenStateView
          kind="loading"
          message="Loading vaults."
          title="Loading Earn…"
        />
      ) : (
        <View style={styles.content}>
          <View style={styles.filters}>
            <WrenSelectionGroup style={styles.filterOptions}>
              <WrenSelectionOption
                compact
                label="All"
                onPress={() => setChainFilter("all")}
                selected={chainFilter === "all"}
                style={[
                  styles.filter,
                  styles.filterAll,
                  largeText && styles.filterLarge,
                ]}
              />
              {uniqueChains(catalog.view.items).map((chain) => (
                <WrenSelectionOption
                  compact
                  key={chain.id}
                  label={chain.name}
                  onPress={() => setChainFilter(chain.id)}
                  selected={chainFilter === chain.id}
                  style={[
                    styles.filter,
                    { minWidth: Math.max(72, chain.name.length * 7 + 28) },
                    largeText && styles.filterLarge,
                  ]}
                />
              ))}
            </WrenSelectionGroup>
          </View>
          <EarnAccountSelector
            accounts={catalog.accounts}
            onManage={() =>
              navigateOnce({
                pathname: "/",
                params: { origin: "earn", sheet: "accounts" },
              })
            }
            selected={catalog.selectedAccount}
          />
          <EarnSection label="Available vaults">
            {catalog.metadataPhase === "paused" ? (
              <EarnNotice text="Yearn data is turned off in Settings." />
            ) : null}
            {catalog.view.items
              .filter(
                (item) =>
                  chainFilter === "all" || item.vault.chainId === chainFilter,
              )
              .map((item) => (
                <EarnVaultRow
                  key={item.vault.id}
                  item={item}
                  onPress={() =>
                    navigateOnce({
                      pathname: "/earn/[id]",
                      params: { id: item.vault.id },
                    })
                  }
                />
              ))}
          </EarnSection>
        </View>
      )}
    </WrenScreen>
  );
}

const styles = StyleSheet.create({
  content: { gap: wrenSpace[3] },
  filters: { paddingTop: 0 },
  filterOptions: { flexDirection: "row", flexWrap: "wrap", gap: wrenSpace[2] },
  filter: { flexGrow: 0 },
  filterAll: { minWidth: 64 },
  filterLarge: { flexBasis: "45%" },
});

function uniqueChains(
  items: NonNullable<ReturnType<typeof useEarnCatalog>["view"]>["items"],
) {
  return [
    ...new Map(
      items.map((item) => [
        item.vault.chainId,
        {
          id: item.vault.chainId,
          name: item.vault.chainName,
        },
      ]),
    ).values(),
  ];
}
