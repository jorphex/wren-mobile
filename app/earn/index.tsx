import { useRouter } from "expo-router";
import { RefreshControl, StyleSheet, Text, View } from "react-native";

import {
  EarnHero,
  EarnSection,
  EarnVaultRow,
} from "../../src/components/earn/EarnPrimitives";
import { useEarnCatalog } from "../../src/components/earn/useEarnCatalog";
import { WrenEvidenceText } from "../../src/components/WrenEvidenceText";
import { WrenScreen } from "../../src/components/WrenScreen";
import { WrenStateView } from "../../src/components/WrenStateView";
import { useSingleNavigation } from "../../src/components/useSingleNavigation";
import {
  EARN_SUPPORTED_CHAIN_IDS,
  type EarnChainId,
} from "../../src/domain/earn";
import { wrenColors } from "../../src/design/wren";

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
  const leaveEarn = () => {
    if (router.canGoBack()) router.back();
    else router.replace("/");
  };

  return (
    <WrenScreen
      onBack={leaveEarn}
      refreshControl={
        <RefreshControl
          colors={[wrenColors.gold]}
          onRefresh={catalog.refresh}
          refreshing={refreshing}
          tintColor={wrenColors.gold}
        />
      }
      hero={<EarnHero />}
      subtitle="A focused selection of established vaults."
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
          message="Reading Wren's fixed Yearn catalog."
          title="Loading vaults"
        />
      ) : (
        <View style={styles.content}>
          {catalog.message ? (
            <Text accessibilityRole="alert" style={styles.error}>
              {catalog.message}
            </Text>
          ) : null}
          {EARN_SUPPORTED_CHAIN_IDS.map((chainId, chainIndex) => {
            const items = catalog.view?.items.filter(
              ({ vault }) => vault.chainId === chainId,
            );
            if (!items || items.length === 0) return null;
            return (
              <EarnSection
                key={chainId}
                label={chainLabel[chainId]}
                separated={chainIndex > 0}
              >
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
            <Text style={styles.metadataStatus}>
              {catalog.metadataPhase === "loading"
                ? "Fetching Yearn data…"
                : catalog.metadataPhase === "suspended"
                  ? "Yearn data pauses in the background."
                  : "Vault list is local. Yearn data is unavailable."}
            </Text>
          )}
        </View>
      )}
    </WrenScreen>
  );
}

const styles = StyleSheet.create({
  content: { gap: 0 },
  error: {
    fontSize: 13,
    lineHeight: 18,
    color: wrenColors.danger,
  },
  metadataStatus: {
    color: wrenColors.textMuted,
    fontSize: 12,
    lineHeight: 16,
  },
});

function formatMetadataTime(value: number | null): string {
  return value === null
    ? "update time unavailable"
    : `updated ${new Date(value).toLocaleString()}`;
}
