import type { PropsWithChildren, ReactNode } from "react";
import {
  ImageBackground,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import { LinearGradient } from "expo-linear-gradient";

import type { EarnReadOnlyCatalogItem } from "../../application/earnReadOnlyCatalog";
import {
  earnVariantObservation,
  formatUntrustedEarnPercent,
  formatUntrustedEarnRisk,
  formatUntrustedEarnUsd,
} from "../../application/earnReadOnlyCatalog";
import type { Account } from "../../domain/account";
import {
  wrenColors,
  wrenFonts,
  wrenSpace,
  wrenTargets,
  wrenTextScale,
  wrenTextStyles,
} from "../../design/wren";
import { AssetMark } from "../assets/AssetMark";
import { YearnLogo } from "./YearnLogo";

const earnGarden =
  require("../../../assets/ui/earn-garden-header-v1.png") as number;

export const compactEarnAddress = (value: string) =>
  `${value.slice(0, 6)}…${value.slice(-4)}`;

export function EarnHero() {
  const { fontScale } = useWindowDimensions();
  return (
    <ImageBackground
      accessible
      accessibilityLabel="Earn. A focused selection of established Yearn vaults."
      accessibilityRole="header"
      resizeMode="cover"
      source={earnGarden}
      style={[
        styles.earnHero,
        fontScale >= wrenTextScale.large && styles.earnHeroLarge,
      ]}
    >
      <LinearGradient
        colors={[
          "rgba(7, 9, 7, 0.98)",
          "rgba(7, 9, 7, 0.92)",
          "rgba(7, 9, 7, 0.20)",
          "rgba(7, 9, 7, 0.08)",
        ]}
        end={{ x: 1, y: 0.5 }}
        locations={[0, 0.42, 0.68, 1]}
        pointerEvents="none"
        start={{ x: 0, y: 0.5 }}
        style={StyleSheet.absoluteFill}
      />
      <View
        accessibilityElementsHidden
        style={[
          styles.heroCopy,
          fontScale >= wrenTextScale.large && styles.heroCopyLarge,
        ]}
      >
        <View style={styles.heroProvider}>
          <Text style={styles.heroEyebrow}>VAULTS BY</Text>
          <View style={styles.yearnLogo}>
            <YearnLogo width={fontScale >= wrenTextScale.large ? 88 : 85} />
          </View>
        </View>
        <Text style={styles.heroTitle}>Earn</Text>
        <Text style={styles.heroSubtitle}>
          A focused selection of established vaults.
        </Text>
      </View>
    </ImageBackground>
  );
}

export function EarnSection({
  children,
  label,
  aside,
  separated = false,
}: PropsWithChildren<{
  readonly label: string;
  readonly aside?: string;
  readonly separated?: boolean;
}>) {
  return (
    <View style={[styles.section, separated && styles.sectionSeparated]}>
      <View style={styles.sectionHeading}>
        <Text accessibilityRole="header" style={styles.sectionLabel}>
          {label}
        </Text>
        {aside ? <Text style={styles.sectionAside}>{aside}</Text> : null}
      </View>
      {children}
    </View>
  );
}

export function EarnVaultRow({
  item,
  onPress,
}: {
  readonly item: EarnReadOnlyCatalogItem;
  readonly onPress: () => void;
}) {
  const { fontScale, width } = useWindowDimensions();
  const stacked = fontScale >= wrenTextScale.large || width < 360;
  const observation = earnVariantObservation(item);
  const apy = observation
    ? formatUntrustedEarnPercent(observation.apy.value)
    : "—";
  const tvl = observation ? formatUntrustedEarnUsd(observation.tvlUsd) : "—";
  const risk = observation
    ? formatUntrustedEarnRisk(observation.riskLevel)
    : "Unrated";
  const networkStatus =
    item.networkAvailability === "enabled"
      ? undefined
      : item.networkAvailability === "disabled"
        ? "Network off"
        : "Network unavailable";
  const metadataLabel = observation
    ? `third-party unverified APY ${apy}, TVL ${tvl}, risk ${risk}`
    : "Yearn market data unavailable";
  return (
    <Pressable
      accessibilityHint="Opens read-only vault details"
      accessibilityLabel={`${item.vault.name}, ${item.vault.asset.symbol}, ${item.vault.chainName}, ${networkStatus ? `${networkStatus}, ` : ""}${metadataLabel}`}
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [
        styles.vaultRow,
        stacked && styles.vaultRowStacked,
        pressed && styles.pressed,
      ]}
    >
      <AssetMark
        chainId={item.vault.chainId}
        contractAddress={item.vault.address}
        showChain={false}
        size="card"
        symbol={item.vault.symbol}
      />
      <View style={styles.vaultBody}>
        <View style={[styles.vaultTop, stacked && styles.vaultTopStacked]}>
          <View style={styles.vaultIdentity}>
            <Text style={styles.vaultName}>{item.vault.name}</Text>
            <Text style={styles.vaultAsset}>{item.vault.asset.symbol}</Text>
          </View>
          <View
            style={[
              styles.vaultObservation,
              stacked && styles.vaultObservationStacked,
            ]}
          >
            <Text style={styles.vaultApy}>{apy}</Text>
            <Text style={styles.vaultApyLabel}>
              {observation?.apy.label ?? "APY"}
            </Text>
          </View>
        </View>
        <Text style={styles.vaultMetrics}>
          {tvl} TVL · {risk}
        </Text>
        {networkStatus ? (
          <Text style={styles.vaultNetwork}>{networkStatus}</Text>
        ) : null}
      </View>
    </Pressable>
  );
}

export function EarnAccountSelector({
  selected,
  onManage,
}: {
  readonly selected: Account | undefined;
  readonly onManage: () => void;
}) {
  if (!selected) {
    return <EarnNotice text="Add an account to read wallet positions." />;
  }
  return (
    <Pressable
      accessibilityHint="Opens the account selector"
      accessibilityLabel={`${selected.type === "watch" ? "Watch-only" : "Local"} account ${compactEarnAddress(selected.address)}`}
      accessibilityRole="button"
      onPress={onManage}
      style={({ pressed }) => [
        styles.accountChoice,
        styles.accountChoiceSelected,
        pressed && styles.pressed,
      ]}
    >
      <Text style={[styles.accountKind, styles.accountKindSelected]}>
        {selected.type === "watch" ? "WATCH" : "LOCAL"}
      </Text>
      <Text style={styles.accountAddress}>
        {compactEarnAddress(selected.address)}
      </Text>
      <Text style={styles.accountKindSelected}>Change</Text>
    </Pressable>
  );
}

export function EarnFact({
  label,
  value,
  mono = false,
  selectable = false,
}: {
  readonly label: string;
  readonly value: ReactNode;
  readonly mono?: boolean;
  readonly selectable?: boolean;
}) {
  const { fontScale, width } = useWindowDimensions();
  const stacked = fontScale >= wrenTextScale.large || width < 360;
  const accessibleValue =
    typeof value === "string" || typeof value === "number"
      ? `${label}: ${value}`
      : undefined;
  return (
    <View
      accessible
      accessibilityLabel={accessibleValue}
      style={[styles.fact, stacked && styles.factStacked]}
    >
      <Text
        accessibilityElementsHidden
        style={[styles.factLabel, stacked && styles.factLabelStacked]}
      >
        {label}
      </Text>
      {typeof value === "string" || typeof value === "number" ? (
        <Text
          selectable={selectable}
          style={[
            styles.factValue,
            stacked && styles.factValueStacked,
            mono && styles.monoValue,
          ]}
        >
          {value}
        </Text>
      ) : (
        <View
          style={[styles.factValueWrap, stacked && styles.factValueWrapStacked]}
        >
          {value}
        </View>
      )}
    </View>
  );
}

export function EarnNotice({
  text,
  tone = "neutral",
  action,
  busy = false,
}: {
  readonly text: string;
  readonly tone?: "neutral" | "warning" | "error";
  readonly action?: Readonly<{ label: string; onPress: () => void }>;
  readonly busy?: boolean;
}) {
  return (
    <View
      accessibilityLiveRegion={busy || tone !== "neutral" ? "polite" : "none"}
      style={[
        styles.notice,
        tone === "warning" && styles.noticeWarning,
        tone === "error" && styles.noticeError,
      ]}
    >
      <Text
        accessibilityRole={tone === "error" ? "alert" : undefined}
        accessibilityState={busy ? { busy: true } : undefined}
        style={styles.noticeText}
      >
        {text}
      </Text>
      {action ? (
        <Pressable
          accessibilityRole="button"
          onPress={action.onPress}
          style={({ pressed }) => [
            styles.noticeAction,
            pressed && styles.pressed,
          ]}
        >
          <Text style={styles.noticeActionText}>{action.label}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  earnHero: {
    justifyContent: "center",
    marginHorizontal: -wrenSpace[5],
    minHeight: 132,
    overflow: "hidden",
    paddingHorizontal: wrenSpace[5],
    paddingVertical: wrenSpace[4],
  },
  earnHeroLarge: { minHeight: 164 },
  heroCopy: { maxWidth: "64%" },
  heroCopyLarge: { maxWidth: "72%" },
  heroProvider: {
    alignItems: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: wrenSpace[2],
  },
  heroEyebrow: {
    color: wrenColors.textMuted,
    fontFamily: wrenFonts.monoRegular,
    fontSize: 10,
    letterSpacing: 1.2,
    lineHeight: 15,
  },
  yearnLogo: { opacity: 0.9 },
  heroTitle: {
    color: wrenColors.textPrimary,
    fontFamily: wrenFonts.uiHeadingSemibold,
    fontSize: 24,
    letterSpacing: -0.24,
    lineHeight: 30,
    marginTop: wrenSpace[1],
  },
  heroSubtitle: {
    color: wrenColors.textSecondary,
    fontFamily: wrenFonts.uiRegular,
    fontSize: 13,
    lineHeight: 18,
    marginTop: wrenSpace[1],
  },
  section: { gap: wrenSpace[1] },
  sectionSeparated: {
    marginTop: wrenSpace[4],
  },
  sectionHeading: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
    minHeight: 24,
  },
  sectionLabel: {
    color: wrenColors.textMuted,
    fontFamily: wrenFonts.uiMedium,
    fontSize: 13,
    lineHeight: 18,
  },
  sectionAside: {
    color: wrenColors.textMuted,
    fontFamily: wrenFonts.monoRegular,
    fontSize: 11,
  },
  vaultRow: {
    alignItems: "flex-start",
    flexDirection: "row",
    gap: wrenSpace[3],
    minHeight: 64,
    paddingVertical: wrenSpace[2],
  },
  vaultRowStacked: { alignItems: "flex-start" },
  vaultBody: { flex: 1, minWidth: 0 },
  vaultTop: {
    alignItems: "flex-start",
    flexDirection: "row",
    gap: wrenSpace[3],
  },
  vaultTopStacked: { flexDirection: "column", gap: wrenSpace[2] },
  vaultIdentity: { flex: 1, gap: 0, minWidth: 0 },
  vaultNetwork: {
    color: wrenColors.textMuted,
    fontFamily: wrenFonts.uiSemibold,
    fontSize: 11,
    lineHeight: 15,
    textTransform: "uppercase",
  },
  vaultName: {
    color: wrenColors.textPrimary,
    fontFamily: wrenFonts.uiMedium,
    fontSize: 14,
    lineHeight: 19,
  },
  vaultAsset: {
    color: wrenColors.textTertiary,
    fontFamily: wrenFonts.uiRegular,
    fontSize: 13,
    lineHeight: 18,
  },
  vaultObservation: { alignItems: "flex-end", minWidth: 96 },
  vaultObservationStacked: {
    alignItems: "flex-start",
    minWidth: 0,
  },
  vaultApy: {
    color: wrenColors.textPrimary,
    fontFamily: wrenFonts.monoMedium,
    fontSize: 17,
    lineHeight: 21,
  },
  vaultApyLabel: {
    color: wrenColors.textMuted,
    fontFamily: wrenFonts.uiMedium,
    fontSize: 10,
    lineHeight: 14,
    textTransform: "uppercase",
  },
  vaultMetrics: {
    color: wrenColors.textMuted,
    fontFamily: wrenFonts.uiRegular,
    fontSize: 12,
    lineHeight: 17,
    marginTop: wrenSpace[1],
  },
  accountStrip: { gap: wrenSpace[2], paddingVertical: wrenSpace[1] },
  accountChoice: {
    borderColor: wrenColors.borderSubtle,
    borderWidth: 1,
    justifyContent: "center",
    minHeight: wrenTargets.action,
    paddingHorizontal: wrenSpace[3],
  },
  accountChoiceSelected: {
    backgroundColor: wrenColors.mossSoft,
    borderColor: wrenColors.moss,
  },
  accountKind: {
    color: wrenColors.textMuted,
    fontFamily: wrenFonts.uiBold,
    fontSize: 10,
    letterSpacing: 1,
  },
  accountKindSelected: { color: wrenColors.moss },
  accountAddress: {
    color: wrenColors.textSecondary,
    fontFamily: wrenFonts.monoRegular,
    fontSize: 11,
    marginTop: 3,
  },
  fact: {
    alignItems: "flex-start",
    flexDirection: "row",
    gap: wrenSpace[4],
    borderBottomColor: wrenColors.borderSubtle,
    borderBottomWidth: StyleSheet.hairlineWidth,
    minHeight: 44,
    paddingVertical: wrenSpace[2],
  },
  factStacked: {
    alignItems: "stretch",
    flexDirection: "column",
    gap: wrenSpace[1],
  },
  factLabel: {
    color: wrenColors.textMuted,
    flexBasis: 92,
    flexShrink: 1,
    fontFamily: wrenFonts.uiMedium,
    fontSize: 12,
    lineHeight: 18,
  },
  factLabelStacked: { flexBasis: "auto", flexShrink: 0 },
  factValue: {
    color: wrenColors.textSecondary,
    flex: 1,
    fontFamily: wrenFonts.uiRegular,
    fontSize: 13,
    lineHeight: 19,
    textAlign: "right",
  },
  factValueStacked: { flex: 0, textAlign: "left" },
  monoValue: { fontFamily: wrenFonts.monoRegular, fontSize: 11 },
  factValueWrap: { alignItems: "flex-end", flex: 1 },
  factValueWrapStacked: { alignItems: "flex-start", flex: 0 },
  notice: {
    backgroundColor: wrenColors.subtle,
    borderLeftColor: wrenColors.borderStrong,
    borderLeftWidth: 2,
    paddingHorizontal: wrenSpace[4],
    paddingVertical: wrenSpace[3],
  },
  noticeWarning: { borderLeftColor: wrenColors.warning },
  noticeError: { borderLeftColor: wrenColors.danger },
  noticeText: {
    ...wrenTextStyles.small,
    color: wrenColors.textTertiary,
  },
  noticeAction: {
    alignSelf: "flex-start",
    justifyContent: "center",
    minHeight: wrenTargets.action,
  },
  noticeActionText: {
    color: wrenColors.gold,
    fontFamily: wrenFonts.uiBold,
    fontSize: 11,
    letterSpacing: 0.9,
  },
  pressed: { opacity: 0.64 },
});
