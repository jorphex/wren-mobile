import { useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { RefreshControl, StyleSheet, View } from "react-native";

import {
  EarnHero,
  EarnSection,
  EarnVaultRow,
} from "../../src/components/earn/EarnPrimitives";
import { useEarnCatalog } from "../../src/components/earn/useEarnCatalog";
import { WrenEvidenceText } from "../../src/components/WrenEvidenceText";
import { WrenHeaderAction } from "../../src/components/WrenHeaderAction";
import { WrenNotice } from "../../src/components/WrenNotice";
import { WrenScreen } from "../../src/components/WrenScreen";
import {
  WrenSelectionGroup,
  WrenSelectionOption,
} from "../../src/components/WrenSelection";
import { WrenStateView } from "../../src/components/WrenStateView";
import { WrenSunkenWell } from "../../src/components/WrenSurface";
import { useSingleNavigation } from "../../src/components/useSingleNavigation";
import {
  useWrenLargeTextLayout,
  wrenColors,
  wrenSpace,
} from "../../src/design/wren";

export default function EarnOverviewScreen() {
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
      headerAction={
        <WrenHeaderAction
          accessibilityLabel="Refresh Earn vaults"
          busy={refreshing}
          disabled={refreshing}
          icon="refresh"
          onPress={catalog.refresh}
        />
      }
      hero={<EarnHero />}
      onBack={leaveEarn}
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
          message={catalog.message ?? "Earn catalog could not be loaded."}
          onAction={catalog.refresh}
          title="Earn is unavailable"
        />
      ) : catalog.phase === "loading" || !catalog.view ? (
        <WrenStateView
          kind="loading"
          message="Reading the fixed Yearn catalog."
          title="Loading vaults"
        />
      ) : (
        <View style={styles.content}>
          {catalog.message ? (
            <WrenNotice
              message={catalog.message}
              title="Yearn market data unavailable"
              tone="warning"
            />
          ) : null}
          <WrenSunkenWell style={styles.filters}>
            <WrenSelectionGroup style={styles.filterOptions}>
              <WrenSelectionOption
                compact
                label="All"
                onPress={() => setChainFilter("all")}
                selected={chainFilter === "all"}
                style={[styles.filter, largeText && styles.filterLarge]}
              />
              {uniqueChains(catalog.view.items).map((chain) => (
                <WrenSelectionOption
                  compact
                  key={chain.id}
                  label={chain.name}
                  onPress={() => setChainFilter(chain.id)}
                  selected={chainFilter === chain.id}
                  style={[styles.filter, largeText && styles.filterLarge]}
                />
              ))}
            </WrenSelectionGroup>
          </WrenSunkenWell>
          <EarnSection label="Selected vaults" list>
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

          {catalog.metadataPhase === "ready" &&
          catalog.view.metadataTrust === "third-party-unverified" ? (
            <WrenEvidenceText trust="third-party">
              {`Yearn Kong · APY, TVL, and risk · ${formatMetadataTime(catalog.view.metadataFetchedAtMs)}`}
            </WrenEvidenceText>
          ) : (
            <WrenNotice
              message={
                catalog.metadataPhase === "loading"
                  ? "Fetching unverified Yearn data…"
                  : catalog.metadataPhase === "suspended"
                    ? "Yearn data pauses in the background. The fixed local vault list remains available."
                    : "The vault list is fixed locally. Unverified Yearn APY, TVL, and risk data is unavailable."
              }
              title="Market observations"
              tone={
                catalog.metadataPhase === "loading" ? "pending" : "uncertain"
              }
            />
          )}
        </View>
      )}
    </WrenScreen>
  );
}

const styles = StyleSheet.create({
  content: { gap: wrenSpace[4] },
  filters: { padding: wrenSpace[1] },
  filterOptions: { flexDirection: "row", flexWrap: "wrap" },
  filter: { flexBasis: 76, flexGrow: 1 },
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

function formatMetadataTime(value: number | null): string {
  return value === null
    ? "update time unavailable"
    : `updated ${new Date(value).toLocaleString()}`;
}
