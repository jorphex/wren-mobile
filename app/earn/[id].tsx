import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { Linking, RefreshControl, StyleSheet, Text, View } from "react-native";

import { usePublicDatabase } from "../../src/components/PublicDatabaseProvider";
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
import { WrenScreen } from "../../src/components/WrenScreen";
import { WrenListRow } from "../../src/components/WrenListRow";
import { WrenIcon } from "../../src/components/WrenIcon";
import {
  WrenSelectionGroup,
  WrenSelectionOption,
} from "../../src/components/WrenSelection";
import { WrenStateView } from "../../src/components/WrenStateView";
import { useSingleAction } from "../../src/components/useSingleAction";
import { useSingleNavigation } from "../../src/components/useSingleNavigation";
import { AssetMark } from "../../src/components/assets/AssetMark";
import { useBalancePrivacyPresentation } from "../../src/components/assets/useBalancePrivacyPresentation";
import {
  ACTIVE_EARN_CATALOG,
  getEarnVariants,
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
  const database = usePublicDatabase();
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
  const vault = ACTIVE_EARN_CATALOG.find(({ id }) => id === vaultId);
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
        <EarnSection label="Vault">
          <View style={styles.overview}>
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
            {observation ? (
              <Text style={styles.marketSummary}>
                {formatUntrustedEarnUsd(observation.tvlUsd)} TVL ·{" "}
                {observation.riskLevel === null
                  ? "Unrated"
                  : `${formatUntrustedEarnRisk(observation.riskLevel)} risk`}
              </Text>
            ) : null}
          </View>
        </EarnSection>

        {vault.kind === "yvUSD" || vault.kind === "yBOLD" ? (
          <EarnSection flow label="Strategy">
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
          </EarnSection>
        ) : null}

        {catalog.phase === "ready" ? (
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
        ) : null}

        {position.phase === "loading" ? (
          <EarnNotice busy text="Checking vault balance…" />
        ) : position.phase === "network-unavailable" ? (
          <EarnNotice
            action={{
              label: "Open networks",
              onPress: () => navigateOnce("/networks"),
            }}
            text={`${vault.chainName} is off.`}
          />
        ) : position.phase === "error" ? (
          <EarnNotice
            action={{ label: "Try again", onPress: position.refresh }}
            text="Could not read this vault."
            tone="error"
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

        <EarnSection label="Links" list>
          <WrenListRow
            accessibilityHint="Leaves Wren and opens Yearn"
            accessibilityRole="link"
            leading={
              <WrenIcon color={wrenColors.textMuted} name="link" size={18} />
            }
            onPress={() => openExternal(externalUrls.yearn)}
            subtitle="External site"
            title="View on Yearn"
          />
          {externalUrls.explorer ? (
            <WrenListRow
              accessibilityHint="Leaves Wren and opens the network explorer"
              accessibilityRole="link"
              leading={
                <WrenIcon color={wrenColors.textMuted} name="link" size={18} />
              }
              onPress={() => openExternal(externalUrls.explorer!)}
              subtitle="External site"
              title="View vault contract"
            />
          ) : null}
        </EarnSection>
        {externalError ? (
          <EarnNotice text={externalError} tone="error" />
        ) : null}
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
  overview: {
    gap: wrenSpace[3],
    paddingBottom: wrenSpace[4],
    paddingHorizontal: wrenSpace[3],
    paddingTop: wrenSpace[2],
  },
  hero: {
    alignItems: "center",
    flexDirection: "row",
    gap: wrenSpace[3],
  },
  heroCopy: { flex: 1, gap: 2 },
  heroNetwork: {
    ...wrenTextStyles.caption,
    color: wrenColors.textMuted,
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
});
