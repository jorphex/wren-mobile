import { useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { RefreshControl, StyleSheet, View } from "react-native";

import {
  EarnSection,
  EarnVaultRow,
} from "../../src/components/earn/EarnPrimitives";
import { useEarnCatalog } from "../../src/components/earn/useEarnCatalog";
import { WrenEvidenceText } from "../../src/components/WrenEvidenceText";
import { WrenHeaderAction } from "../../src/components/WrenHeaderAction";
import { WrenNotice } from "../../src/components/WrenNotice";
import { WrenScreen } from "../../src/components/WrenScreen";
import { WrenStateView } from "../../src/components/WrenStateView";
import { useSingleNavigation } from "../../src/components/useSingleNavigation";
import {
  EARN_SUPPORTED_CHAIN_IDS,
  type EarnChainId,
} from "../../src/domain/earn";
import { wrenColors, wrenSpace } from "../../src/design/wren";

const chainLabel: Readonly<Record<EarnChainId, string>> = Object.freeze({
  "eip155:1": "Ethereum",
  "eip155:8453": "Base",
  "eip155:747474": "Katana",
});

export default function EarnOverviewScreen() {
  const router = useRouter();
  const navigateOnce = useSingleNavigation();
  const catalog = useEarnCatalog();
  const refreshing =
    catalog.phase === "loading" || catalog.metadataPhase === "loading";
  const [pullRefreshing, setPullRefreshing] = useState(false);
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
      subtitle="A small selection of established earning options."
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
          {EARN_SUPPORTED_CHAIN_IDS.map((chainId) => {
            const items = catalog.view?.items.filter(
              ({ vault }) => vault.chainId === chainId,
            );
            if (!items || items.length === 0) return null;
            return (
              <EarnSection key={chainId} label={chainLabel[chainId]} list>
                {items.map((item) => (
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
            );
          })}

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
});

function formatMetadataTime(value: number | null): string {
  return value === null
    ? "update time unavailable"
    : `updated ${new Date(value).toLocaleString()}`;
}
