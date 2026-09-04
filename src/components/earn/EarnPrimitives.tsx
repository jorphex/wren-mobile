import type { PropsWithChildren, ReactNode } from "react";
import {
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
import { WrenListRow } from "../WrenListRow";
import { WrenNotice as SharedWrenNotice } from "../WrenNotice";
import { WrenFilmFrame, WrenIconWell } from "../WrenSurface";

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
  const { width } = useWindowDimensions();
  const stacked = useWrenLargeTextLayout() || width < 360;
  const observation = earnVariantObservation(item);
  const apy = observation
    ? formatUntrustedEarnPercent(observation.apy.value)
    : "—";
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
    ? `third-party unverified APY ${apy}, risk ${risk}`
    : "Yearn market data unavailable";
  return (
    <Pressable
      accessibilityHint="Opens vault details"
      accessibilityLabel={`${item.vault.name}, ${item.vault.asset.symbol}, ${item.vault.chainName}, ${networkStatus ? `${networkStatus}, ` : ""}${metadataLabel}`}
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [
        styles.vaultRow,
        stacked && styles.vaultRowStacked,
        pressed && styles.pressed,
      ]}
    >
      <WrenIconWell>
        <AssetMark
          chainId={item.vault.chainId}
          contractAddress={item.vault.address}
          showChain={false}
          size="card"
          symbol={item.vault.symbol}
        />
      </WrenIconWell>
      <View style={styles.vaultBody}>
        <View style={[styles.vaultTop, stacked && styles.vaultTopStacked]}>
          <View style={styles.vaultIdentity}>
            <Text
              ellipsizeMode="tail"
              numberOfLines={stacked ? 2 : 1}
              style={styles.vaultName}
            >
              {item.vault.name}
            </Text>
            <Text
              ellipsizeMode="tail"
              numberOfLines={1}
              style={styles.vaultAsset}
            >
              {item.vault.asset.symbol} · {item.vault.chainName}
            </Text>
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
        <Text style={styles.vaultMetrics}>{risk} risk</Text>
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
    return <EarnNotice text="Add an account to use Earn." />;
  }
  return (
    <WrenFilmFrame seed={407}>
      <WrenListRow
        accessibilityHint="Opens the account selector"
        accessibilityLabel={`${selected.type === "watch" ? "Watch-only" : "Local"} account. Full address ${selected.address}`}
        onPress={onManage}
        subtitle={compactAddress(selected.address)}
        title={
          selected.type === "watch" ? "Watch-only account" : "Local wallet"
        }
      />
    </WrenFilmFrame>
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
  const actionControl = action ? (
    <WrenButton
      label={action.label}
      onPress={action.onPress}
      variant="secondary"
    />
  ) : null;
  if (!busy && tone === "neutral") {
    return (
      <View style={styles.neutralNotice}>
        <Text accessibilityLiveRegion="polite" style={styles.neutralNoticeText}>
          {text}
        </Text>
        {actionControl}
      </View>
    );
  }
  return (
    <View style={styles.noticeFlow}>
      <SharedWrenNotice
        message={text}
        title={
          busy
            ? "Checking Earn"
            : tone === "error"
              ? "Earn action unavailable"
              : "Review before continuing"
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
      {actionControl}
    </View>
  );
}

const styles = StyleSheet.create({
  sectionSeparated: {
    marginTop: wrenSpace[4],
  },
  neutralNotice: { gap: wrenSpace[2], paddingVertical: wrenSpace[1] },
  neutralNoticeText: {
    ...wrenTextStyles.small,
    color: wrenColors.textTertiary,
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
    paddingHorizontal: wrenSpace[2],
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
    ...wrenTextStyles.sheetTitle,
    color: wrenColors.textPrimary,
    fontFamily: wrenFonts.monoMedium,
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
