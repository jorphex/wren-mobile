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
  formatEarnDuration,
  formatEarnBaseUnits,
  formatUntrustedEarnPercent,
  formatUntrustedEarnRisk,
  formatUntrustedEarnUsd,
  visibleEarnPositionVariants,
} from "../../src/application/earnReadOnlyCatalog";
import {
  EarnAccountSelector,
  EarnFact,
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
import {
  MASKED_BALANCE_VALUE,
  useBalancePrivacyPresentation,
} from "../../src/components/assets/useBalancePrivacyPresentation";
import {
  getEarnVariants,
  getEarnVault,
  type EarnVariantId,
} from "../../src/domain/earn";
import type {
  EarnPositionCooldown,
  EarnVaultPositionSnapshot,
} from "../../src/domain/earnPosition";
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
  const [nowMs, setNowMs] = useState(() => Date.now());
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
  const positionObservedAt =
    position.phase === "ready" ? position.snapshot.retrievedAtMs : null;
  useEffect(() => {
    if (positionObservedAt === null) return;
    const timer = setInterval(() => setNowMs(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, [positionObservedAt]);
  const leaveDetail = () => {
    if (router.canGoBack()) router.back();
    else router.replace("/earn");
  };

  if (!vault || !variants) {
    return (
      <WrenScreen
        backLabel="Earn"
        onBack={leaveDetail}
        subtitle="Read only"
        title="Vault not found"
      >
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
  const lockedCooldown =
    position.phase === "ready"
      ? position.snapshot.variants.find(({ id }) => id === "locked")?.cooldown
      : null;
  const positionSnapshot =
    position.phase === "ready" ? position.snapshot : undefined;
  const hasVisiblePosition = positionSnapshot
    ? visibleEarnPositionVariants(positionSnapshot).length > 0
    : false;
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
                    lockedCooldown,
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
          <EarnSection label="Yearn data">
            <>
              <EarnFact
                label={observation.apy.label}
                mono
                value={formatUntrustedEarnPercent(observation.apy.value)}
              />
              <EarnFact
                label="TVL"
                mono
                value={formatUntrustedEarnUsd(observation.tvlUsd)}
              />
              <EarnFact
                label={
                  selectedVariant === "locked"
                    ? "Underlying vault risk"
                    : "Risk"
                }
                value={
                  observation.riskLevel === null
                    ? "Unrated"
                    : `${formatUntrustedEarnRisk(observation.riskLevel)} · Yearn level ${observation.riskLevel}/5`
                }
              />
            </>
          </EarnSection>
        ) : null}

        {catalog.phase === "ready" ? (
          <EarnSection label="Account" list>
            <EarnAccountSelector
              onManage={() =>
                navigateOnce({
                  pathname: "/",
                  params: { origin: "earn", sheet: "accounts" },
                })
              }
              selected={catalog.selectedAccount}
            />
          </EarnSection>
        ) : null}

        {hasVisiblePosition && positionSnapshot ? (
          <EarnSection label="Position">
            <PositionState
              nowMs={nowMs}
              snapshot={positionSnapshot}
              vaultId={vault.id}
              valuesHidden={privacy.accountValuesHidden}
            />
          </EarnSection>
        ) : null}

        <EarnWorkflowActions
          account={catalog.selectedAccount}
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

function PositionState({
  snapshot,
  vaultId,
  nowMs,
  valuesHidden = true,
}: {
  readonly snapshot: EarnVaultPositionSnapshot;
  readonly vaultId: string;
  readonly nowMs: number;
  readonly valuesHidden?: boolean;
}) {
  const policies = getEarnVariants(vaultId) ?? [];
  const visibleVariants = visibleEarnPositionVariants(snapshot);
  const stale = nowMs - snapshot.retrievedAtMs > 5 * 60_000;
  return (
    <>
      {stale ? (
        <View style={styles.inlineNotice}>
          <EarnNotice
            text="Position data is over five minutes old. Pull to refresh."
            tone="warning"
          />
        </View>
      ) : null}
      {visibleVariants.length > 0
        ? visibleVariants.map((variant) => {
            const policy = policies.find(({ id }) => id === variant.id);
            if (!policy) return null;
            return (
              <View key={variant.id} style={styles.variantBlock}>
                {variant.sharesBaseUnits !== 0n ? (
                  <EarnFact
                    label={variantLabel(vaultId, variant.id, policy.name)}
                    mono
                    value={
                      valuesHidden
                        ? MASKED_BALANCE_VALUE
                        : `${formatEarnBaseUnits(
                            variant.assetsBaseUnits,
                            policy.asset.decimals,
                          )} ${policy.asset.symbol}`
                    }
                  />
                ) : null}
                {variant.sharesBaseUnits !== 0n ? (
                  <EarnFact
                    label="Vault shares"
                    mono
                    value={
                      valuesHidden
                        ? MASKED_BALANCE_VALUE
                        : `${formatEarnBaseUnits(
                            variant.sharesBaseUnits,
                            policy.decimals,
                          )} ${policy.symbol}`
                    }
                  />
                ) : null}
                {variant.cooldown && variant.cooldown.status !== "none" ? (
                  <CooldownFacts
                    cooldown={variant.cooldown}
                    decimals={policy.decimals}
                    symbol={policy.symbol}
                    valuesHidden={valuesHidden}
                  />
                ) : null}
              </View>
            );
          })
        : null}
    </>
  );
}

function CooldownFacts({
  cooldown,
  decimals,
  symbol,
  valuesHidden = true,
}: {
  readonly cooldown: EarnPositionCooldown;
  readonly decimals: number;
  readonly symbol: string;
  readonly valuesHidden?: boolean;
}) {
  return (
    <>
      <EarnFact label="Cooldown" value={cooldownLabel(cooldown.status)} />
      {cooldown.status === "expired" ? (
        <View style={styles.inlineNotice}>
          <EarnNotice
            text="The withdrawal window expired. Start a new cooldown to withdraw."
            tone="warning"
          />
        </View>
      ) : null}
      <EarnFact
        label="Held shares"
        mono
        value={
          valuesHidden
            ? MASKED_BALANCE_VALUE
            : `${formatEarnBaseUnits(
                cooldown.sharesBaseUnits,
                decimals,
              )} ${symbol}`
        }
      />
      <EarnFact
        label="Cooldown ends"
        value={formatUnixSeconds(cooldown.cooldownEnd)}
      />
      <EarnFact
        label="Window ends"
        value={formatUnixSeconds(cooldown.windowEnd)}
      />
    </>
  );
}

function variantLabel(vaultId: string, id: string, fallback: string): string {
  if (vaultId === "ethereum-yvusd") {
    return id === "locked" ? "Locked" : "Flexible";
  }
  if (vaultId === "ethereum-ybold") {
    return id === "staked" ? "Staked" : "Unstaked";
  }
  return fallback;
}

function earnVariantTitle(kind: string, id: EarnVariantId): string {
  if (kind === "yBOLD") return id === "direct" ? "Stake yBOLD" : "BOLD zap";
  return id === "locked" ? "Locked" : "Flexible";
}

function earnVariantDescription(
  kind: string,
  id: EarnVariantId,
  cooldown: EarnPositionCooldown | null | undefined,
): string {
  if (kind === "yBOLD") {
    return id === "direct"
      ? "Stake existing yBOLD directly."
      : "Deposit BOLD through the fixed zap, or withdraw staked yBOLD.";
  }
  if (id !== "locked") return "Deposit and withdraw without a cooldown.";
  return cooldown
    ? `Higher displayed APY with a ${formatEarnDuration(cooldown.cooldownDuration)} cooldown and ${formatEarnDuration(cooldown.withdrawalWindow)} withdrawal window.`
    : "Higher displayed APY with a cooldown and a limited withdrawal window.";
}

function cooldownLabel(status: EarnPositionCooldown["status"]): string {
  switch (status) {
    case "none":
      return "None";
    case "cooling-down":
      return "Cooling down";
    case "withdrawal-window":
      return "Withdrawal window";
    case "expired":
      return "Window expired";
  }
}

function formatUnixSeconds(value: bigint): string {
  const milliseconds = value * 1_000n;
  if (milliseconds > 8_640_000_000_000_000n) {
    return "Time outside supported range";
  }
  return new Date(Number(milliseconds)).toLocaleString();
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
  variantBlock: { marginTop: wrenSpace[2] },
  inlineNotice: { paddingVertical: wrenSpace[2] },
});
