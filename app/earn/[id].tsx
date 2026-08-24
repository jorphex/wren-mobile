import { useLocalSearchParams, useRouter } from "expo-router";
import { useSQLiteContext } from "expo-sqlite";
import { useEffect, useState } from "react";
import {
  Linking,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  View,
} from "react-native";

import {
  defaultEarnDisplayVariant,
  earnVariantObservation,
  earnVaultExternalUrls,
  formatUntrustedEarnPercent,
  formatUntrustedEarnRisk,
  formatUntrustedEarnUsd,
} from "../../src/application/earnReadOnlyCatalog";
import {
  EarnAccountSelector,
  EarnNotice,
  EarnSection,
} from "../../src/components/earn/EarnPrimitives";
import { useEarnCatalog } from "../../src/components/earn/useEarnCatalog";
import { useEarnPosition } from "../../src/components/earn/useEarnPosition";
import { EarnWorkflowActions } from "../../src/components/earn/EarnWorkflowActions";
import { WrenHeaderAction } from "../../src/components/WrenHeaderAction";
import { WrenScreen } from "../../src/components/WrenScreen";
import {
  WrenSelectionGroup,
  WrenSelectionOption,
} from "../../src/components/WrenSelection";
import { WrenStateView } from "../../src/components/WrenStateView";
import { WrenSunkenWell } from "../../src/components/WrenSurface";
import { useSingleAction } from "../../src/components/useSingleAction";
import { useSingleNavigation } from "../../src/components/useSingleNavigation";
import { AssetMark } from "../../src/components/assets/AssetMark";
import { useBalancePrivacyPresentation } from "../../src/components/assets/useBalancePrivacyPresentation";
import {
  getEarnVariants,
  getEarnVault,
  type EarnVariantId,
} from "../../src/domain/earn";
import {
  useWrenLargeTextLayout,
  wrenColors,
  wrenFonts,
  wrenSpace,
  wrenTextStyles,
} from "../../src/design/wren";

export default function EarnVaultDetailScreen() {
  const database = useSQLiteContext();
  const router = useRouter();
  const externalLauncher = useSingleAction();
  const navigateOnce = useSingleNavigation();
  const params = useLocalSearchParams<{ id?: string | string[] }>();
  const vaultId =
    typeof params.id === "string" &&
    params.id.length <= 64 &&
    /^[a-z0-9-]+$/.test(params.id)
      ? params.id
      : "";
  const vault = getEarnVault(vaultId);
  const variants = vault ? getEarnVariants(vault.id) : undefined;
  const catalog = useEarnCatalog();
  const item = catalog.view?.items.find(
    ({ vault: candidate }) => candidate.id === vault?.id,
  );
  const position = useEarnPosition(
    catalog.selectedAccount,
    item?.chain ?? null,
    vault?.id ?? "",
  );
  const privacy = useBalancePrivacyPresentation(database, []);
  const [requestedVariant, setRequestedVariant] = useState<EarnVariantId>();
  const [externalError, setExternalError] = useState<string>();
  const [pullRefreshing, setPullRefreshing] = useState(false);
  const largeText = useWrenLargeTextLayout();
  const refreshing =
    catalog.phase === "loading" ||
    catalog.metadataPhase === "loading" ||
    position.phase === "loading";
  useEffect(() => {
    if (refreshing || !pullRefreshing) return;
    const frame = requestAnimationFrame(() => setPullRefreshing(false));
    return () => cancelAnimationFrame(frame);
  }, [pullRefreshing, refreshing]);
  const leaveDetail = () => {
    if (router.canGoBack()) router.back();
    else router.replace("/earn");
  };

  if (!vault || !variants) {
    return (
      <WrenScreen backLabel="Earn" onBack={leaveDetail} title="Vault not found">
        <WrenStateView
          actionLabel="Back to Earn"
          kind="error"
          message="This vault is not in Wren's local catalog."
          onAction={() => router.replace("/earn")}
          title="Unknown vault"
        />
      </WrenScreen>
    );
  }

  const observation =
    item && variants
      ? earnVariantObservation(
          item,
          variants.some(({ id }) => id === requestedVariant)
            ? requestedVariant
            : defaultEarnDisplayVariant(vault),
        )
      : null;
  const selectedVariant = variants.some(({ id }) => id === requestedVariant)
    ? requestedVariant!
    : defaultEarnDisplayVariant(vault);
  const externalUrls = earnVaultExternalUrls(vault, item?.chain ?? null);
  const positionSnapshot =
    position.phase === "ready" ? position.snapshot : undefined;
  const openExternal = (url: string) =>
    externalLauncher.run(async () => {
      setExternalError(undefined);
      try {
        await Linking.openURL(url);
      } catch {
        setExternalError("The external link could not be opened.");
      }
    });
  return (
    <WrenScreen
      backLabel="Earn"
      headerAction={
        <WrenHeaderAction
          accessibilityLabel="Refresh Earn vault and position"
          busy={
            catalog.phase === "loading" ||
            catalog.metadataPhase === "loading" ||
            position.phase === "loading"
          }
          icon="refresh"
          onPress={() => {
            catalog.refresh();
            position.refresh();
          }}
        />
      }
      onBack={leaveDetail}
      refreshControl={
        <RefreshControl
          colors={[wrenColors.gold]}
          onRefresh={() => {
            setPullRefreshing(true);
            catalog.refresh();
            position.refresh();
          }}
          progressBackgroundColor={wrenColors.panel}
          refreshing={pullRefreshing && refreshing}
          tintColor={wrenColors.gold}
        />
      }
      title={vault.name}
    >
      <View style={styles.content}>
        <View style={styles.hero}>
          <AssetMark
            chainId={vault.chainId}
            contractAddress={vault.address}
            showChain={false}
            size="hero"
            symbol={vault.symbol}
          />
          <View style={styles.heroCopy}>
            <Text style={styles.heroNetwork}>{vault.chainName}</Text>
            <Text style={styles.heroAsset}>{vault.asset.symbol}</Text>
          </View>
        </View>
        <Text style={styles.description}>{vault.description}</Text>

        {vault.kind === "yvUSD" || vault.kind === "yBOLD" ? (
          <EarnSection flow label="Strategy">
            <WrenSunkenWell style={styles.variantWell}>
              <WrenSelectionGroup style={styles.variantChoices}>
                {variants.map((variant) => {
                  const selected = selectedVariant === variant.id;
                  const variantObservation = earnVariantObservation(
                    item,
                    variant.id,
                  );
                  const description = earnVariantDescription(
                    vault.kind,
                    variant.id,
                  );
                  return (
                    <WrenSelectionOption
                      accessibilityLabel={`${earnVariantTitle(vault.kind, variant.id)}, ${formatUntrustedEarnPercent(variantObservation?.apy.value ?? null)}. ${description}`}
                      key={variant.id}
                      label={earnVariantTitle(vault.kind, variant.id)}
                      onPress={() => setRequestedVariant(variant.id)}
                      selected={selected}
                      style={styles.variantChoice}
                    >
                      <View style={styles.variantChoiceCopy}>
                        <View
                          style={[
                            styles.variantChoiceTop,
                            largeText && styles.variantChoiceTopLargeText,
                          ]}
                        >
                          <Text
                            style={[
                              styles.variantChoiceTitle,
                              selected && styles.variantChoiceTitleSelected,
                            ]}
                          >
                            {earnVariantTitle(vault.kind, variant.id)}
                          </Text>
                          <Text
                            style={[
                              styles.variantChoiceValue,
                              selected && styles.variantChoiceTextSelected,
                            ]}
                          >
                            {variantObservation
                              ? formatUntrustedEarnPercent(
                                  variantObservation.apy.value,
                                )
                              : "—"}
                          </Text>
                        </View>
                        <Text
                          style={[
                            styles.variantChoiceDescription,
                            selected && styles.variantChoiceTextSelected,
                          ]}
                        >
                          {description}
                        </Text>
                      </View>
                    </WrenSelectionOption>
                  );
                })}
              </WrenSelectionGroup>
            </WrenSunkenWell>
          </EarnSection>
        ) : null}

        {observation ? (
          <Text style={styles.marketSummary}>
            {formatUntrustedEarnPercent(observation.apy.value)} APY ·{" "}
            {formatUntrustedEarnUsd(observation.tvlUsd)} TVL ·{" "}
            {observation.riskLevel === null
              ? "Unrated"
              : `${formatUntrustedEarnRisk(observation.riskLevel)} risk`}
          </Text>
        ) : null}

        {catalog.phase === "ready" ? (
          <EarnAccountSelector
            onManage={() =>
              navigateOnce({
                pathname: "/",
                params: { origin: "earn", sheet: "accounts" },
              })
            }
            selected={catalog.selectedAccount}
          />
        ) : null}

        <EarnWorkflowActions
          account={catalog.selectedAccount}
          metadata={catalog.metadata}
          onRefresh={() => {
            catalog.refresh();
            position.refresh();
          }}
          snapshot={positionSnapshot}
          valuesHidden={privacy.accountValuesHidden}
          variantId={selectedVariant}
          vault={vault}
        />

        <EarnSection flow label="Links">
          <Pressable
            accessibilityHint="Leaves Wren"
            accessibilityRole="link"
            onPress={() => openExternal(externalUrls.yearn)}
            style={({ pressed }) => [
              styles.externalLink,
              pressed && styles.pressed,
            ]}
          >
            <Text style={styles.externalLinkText}>
              View on Yearn (external)
            </Text>
          </Pressable>
          {externalUrls.explorer ? (
            <Pressable
              accessibilityHint="Leaves Wren"
              accessibilityRole="link"
              onPress={() => openExternal(externalUrls.explorer!)}
              style={({ pressed }) => [
                styles.externalLink,
                pressed && styles.pressed,
              ]}
            >
              <Text style={styles.externalLinkText}>
                View vault contract (external)
              </Text>
            </Pressable>
          ) : null}
          {externalError ? (
            <EarnNotice text={externalError} tone="error" />
          ) : null}
        </EarnSection>
      </View>
    </WrenScreen>
  );
}

function earnVariantTitle(kind: string, id: EarnVariantId): string {
  if (kind === "yBOLD") return id === "direct" ? "Stake yBOLD" : "BOLD zap";
  return id === "locked" ? "Locked" : "Flexible";
}

function earnVariantDescription(kind: string, id: EarnVariantId): string {
  if (kind === "yBOLD") {
    return id === "direct"
      ? "Stake existing yBOLD directly."
      : "Deposit BOLD through the fixed zap, or withdraw staked yBOLD.";
  }
  if (id !== "locked") return "Deposit and withdraw anytime.";
  return "Higher APY with a timed exit.";
}

const styles = StyleSheet.create({
  content: { gap: wrenSpace[4] },
  hero: {
    alignItems: "center",
    flexDirection: "row",
    gap: wrenSpace[3],
  },
  heroCopy: { flex: 1, gap: 2 },
  heroNetwork: {
    ...wrenTextStyles.caption,
    color: wrenColors.textMuted,
    textTransform: "uppercase",
  },
  heroAsset: { ...wrenTextStyles.heading, color: wrenColors.textPrimary },
  description: {
    ...wrenTextStyles.small,
    color: wrenColors.textTertiary,
  },
  marketSummary: {
    ...wrenTextStyles.small,
    color: wrenColors.textSecondary,
  },
  variantChoices: {
    gap: wrenSpace[1],
  },
  variantWell: { padding: wrenSpace[1] },
  variantChoice: {
    alignSelf: "stretch",
    minHeight: 56,
  },
  variantChoiceCopy: { gap: wrenSpace[1] },
  variantChoiceTop: {
    alignItems: "center",
    flexDirection: "row",
    gap: wrenSpace[3],
    justifyContent: "space-between",
  },
  variantChoiceTopLargeText: {
    alignItems: "flex-start",
    flexDirection: "column",
  },
  variantChoiceTitle: {
    ...wrenTextStyles.small,
    color: wrenColors.textPrimary,
  },
  variantChoiceTitleSelected: {
    color: wrenColors.goldHover,
    fontFamily: wrenFonts.uiMedium,
  },
  variantChoiceValue: {
    ...wrenTextStyles.mono,
    color: wrenColors.textPrimary,
  },
  variantChoiceDescription: {
    ...wrenTextStyles.caption,
    color: wrenColors.textTertiary,
  },
  variantChoiceTextSelected: { color: wrenColors.goldHover },
  externalLink: {
    alignItems: "flex-start",
    justifyContent: "center",
    minHeight: 48,
    paddingVertical: wrenSpace[2],
  },
  externalLinkText: {
    ...wrenTextStyles.small,
    color: wrenColors.gold,
    textDecorationLine: "underline",
  },
  pressed: { opacity: 0.72 },
});
