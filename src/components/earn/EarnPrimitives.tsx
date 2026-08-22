import type { PropsWithChildren, ReactNode } from "react";
import {
  Animated,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";

import type { EarnReadOnlyCatalogItem } from "../../application/earnReadOnlyCatalog";
import {
  earnVariantObservation,
  formatUntrustedEarnPercent,
  formatUntrustedEarnRisk,
  formatUntrustedEarnUsd,
} from "../../application/earnReadOnlyCatalog";
import type { Account } from "../../domain/account";
import { compactAddress } from "../../design/addressPresentation";
import {
  wrenColors,
  wrenFonts,
  wrenSpace,
  wrenTextStyles,
  useWrenLargeTextLayout,
} from "../../design/wren";
import { AssetMark } from "../assets/AssetMark";
import { WrenButton } from "../WrenButton";
import { WrenFactRow, WrenLedgerSection, WrenListSection } from "../WrenLedger";
import { WrenIcon } from "../WrenIcon";
import { WrenListRow } from "../WrenListRow";
import { WrenNotice as SharedWrenNotice } from "../WrenNotice";
import { useWrenPressFeedback } from "../useWrenPressFeedback";

export function EarnSection({
  children,
  label,
  aside,
  flow = false,
  footer,
  list = false,
  separated = false,
}: PropsWithChildren<{
  readonly label: string;
  readonly aside?: string;
  readonly flow?: boolean;
  readonly footer?: ReactNode;
  readonly list?: boolean;
  readonly separated?: boolean;
}>) {
  if (list) {
    return (
      <WrenListSection
        accessory={
          aside ? <Text style={styles.sectionAside}>{aside}</Text> : null
        }
        footer={footer}
        style={separated ? styles.sectionSeparated : undefined}
        title={label}
      >
        {children}
      </WrenListSection>
    );
  }
  return (
    <WrenLedgerSection
      accessory={
        aside ? <Text style={styles.sectionAside}>{aside}</Text> : null
      }
      flow={flow}
      footer={footer}
      style={separated ? styles.sectionSeparated : undefined}
      title={label}
    >
      {children}
    </WrenLedgerSection>
  );
}

export function EarnVaultRow({
  item,
  onPress,
}: {
  readonly item: EarnReadOnlyCatalogItem;
  readonly onPress: () => void;
}) {
  const pressFeedback = useWrenPressFeedback();
  const { width } = useWindowDimensions();
  const stacked = useWrenLargeTextLayout() || width < 360;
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
    <AnimatedPressable
      accessibilityHint="Opens read-only vault details"
      accessibilityLabel={`${item.vault.name}, ${item.vault.asset.symbol}, ${item.vault.chainName}, ${networkStatus ? `${networkStatus}, ` : ""}${metadataLabel}`}
      accessibilityRole="button"
      onPress={onPress}
      onPressIn={pressFeedback.onPressIn}
      onPressOut={pressFeedback.onPressOut}
      style={[
        styles.vaultRow,
        stacked && styles.vaultRowStacked,
        pressFeedback.style,
        pressFeedback.pressed && styles.pressed,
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
      <WrenIcon
        accessibilityElementsHidden
        color={wrenColors.textMuted}
        name="chevron-right"
        size={18}
        style={styles.vaultChevron}
      />
    </AnimatedPressable>
  );
}

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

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
    <WrenListRow
      accessibilityHint="Opens the account selector"
      accessibilityLabel={`${selected.type === "watch" ? "Watch-only" : "Local"} account. Full address ${selected.address}`}
      onPress={onManage}
      subtitle={compactAddress(selected.address)}
      title={selected.type === "watch" ? "Watch-only account" : "Local wallet"}
    />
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
  return (
    <WrenFactRow
      label={label}
      value={value}
      valueRole={mono || selectable ? "technical" : "text"}
    />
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
    <View style={styles.noticeFlow}>
      <SharedWrenNotice
        message={text}
        title={
          busy
            ? "Checking Earn"
            : tone === "error"
              ? "Earn action unavailable"
              : tone === "warning"
                ? "Review before continuing"
                : "Earn information"
        }
        tone={
          busy
            ? "pending"
            : tone === "error"
              ? "danger"
              : tone === "warning"
                ? "warning"
                : "info"
        }
      />
      {action ? (
        <WrenButton
          label={action.label}
          onPress={action.onPress}
          variant="secondary"
        />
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
    fontSize: 12,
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
  sectionSeparated: {
    marginTop: wrenSpace[4],
  },
  sectionAside: {
    ...wrenTextStyles.caption,
    color: wrenColors.textMuted,
  },
  vaultRow: {
    alignItems: "flex-start",
    flexDirection: "row",
    gap: wrenSpace[3],
    minHeight: 60,
    marginBottom: wrenSpace[1],
    paddingVertical: wrenSpace[2],
  },
  vaultRowStacked: { alignItems: "flex-start" },
  vaultBody: { flex: 1, minWidth: 0 },
  vaultChevron: { alignSelf: "center" },
  vaultTop: {
    alignItems: "flex-start",
    flexDirection: "row",
    gap: wrenSpace[3],
  },
  vaultTopStacked: { flexDirection: "column", gap: wrenSpace[2] },
  vaultIdentity: { flex: 1, gap: 0, minWidth: 0 },
  vaultNetwork: {
    ...wrenTextStyles.caption,
    color: wrenColors.textMuted,
    fontFamily: wrenFonts.uiSemibold,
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
    ...wrenTextStyles.caption,
    color: wrenColors.textMuted,
    fontFamily: wrenFonts.uiMedium,
    textTransform: "uppercase",
  },
  vaultMetrics: {
    color: wrenColors.textMuted,
    fontFamily: wrenFonts.uiRegular,
    fontSize: 12,
    lineHeight: 17,
    marginTop: wrenSpace[1],
  },
  noticeFlow: { gap: wrenSpace[2] },
  pressed: { opacity: 0.64 },
});
