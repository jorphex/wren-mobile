import { StyleSheet, Text, useWindowDimensions, View } from "react-native";

import type {
  ActivityTimelineEntry,
  ActivityTimelineStatus,
} from "../../application/activityTimeline";
import { formatBaseUnits } from "../../domain/balance";
import {
  wrenColors,
  wrenFonts,
  wrenSpace,
  wrenTextStyles,
} from "../../design/wren";
const STATUS_COPY: Readonly<
  Record<
    ActivityTimelineStatus,
    { readonly label: string; readonly detail: string }
  >
> = Object.freeze({
  signed: {
    label: "Signed locally",
    detail: "No network submission is recorded.",
  },
  uncertain: {
    label: "Submission uncertain",
    detail: "May still confirm.",
  },
  submitted: {
    label: "Submitted",
    detail: "Sent to the network; awaiting receipt.",
  },
  confirmed: {
    label: "Confirmed",
    detail: "Configured RPC reports canonical inclusion; not finality.",
  },
  failed: {
    label: "Failed on-chain",
    detail: "The network reported a failed receipt.",
  },
  reorged: {
    label: "Reorg detected",
    detail: "Previously reported receipt changed or disappeared.",
  },
  interrupted: {
    label: "Review cancelled",
    detail: "No transaction was signed or sent.",
  },
  "monitoring-stopped": {
    label: "Monitoring stopped",
    detail: "Wren stopped checking after 30 days.",
  },
});

const STATUS_TONES: Readonly<Record<ActivityTimelineStatus, string>> =
  Object.freeze({
    signed: wrenColors.textSecondary,
    uncertain: wrenColors.warning,
    submitted: wrenColors.info,
    confirmed: wrenColors.success,
    failed: wrenColors.danger,
    reorged: wrenColors.warning,
    interrupted: wrenColors.textMuted,
    "monitoring-stopped": wrenColors.textMuted,
  });

const STATUS_PIXELS: Readonly<
  Record<ActivityTimelineStatus, readonly string[]>
> = Object.freeze({
  signed: ["01110", "01000", "01110", "01000", "01110"],
  uncertain: ["01110", "00010", "00100", "00000", "00100"],
  submitted: ["00100", "00010", "11111", "00010", "00100"],
  confirmed: ["00000", "00001", "10010", "01100", "00000"],
  failed: ["10001", "01010", "00100", "01010", "10001"],
  reorged: ["01110", "10001", "00101", "01001", "01110"],
  interrupted: ["00000", "00000", "11111", "00000", "00000"],
  "monitoring-stopped": ["00000", "01010", "01010", "01010", "00000"],
});

function compact(value: string): string {
  return `${value.slice(0, 6)}…${value.slice(-4)}`;
}

function networkLabel(chainId: string): string {
  if (chainId === "eip155:1") return "Mainnet";
  if (chainId === "eip155:11155111") return "Sepolia";
  return `Network ${chainId.slice("eip155:".length)}`;
}

function valueLabel(entry: ActivityTimelineEntry): string {
  const symbol = entry.chainId === "eip155:11155111" ? "sepETH" : "ETH";
  const exact = formatBaseUnits(entry.valueBaseUnits, 18);
  return `${exact} ${symbol}`;
}

function timeLabel(milliseconds: number): string {
  try {
    const date = new Date(milliseconds);
    if (Number.isNaN(date.getTime())) return "Time unavailable";
    return new Intl.DateTimeFormat(undefined, {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    }).format(date);
  } catch {
    return "Time unavailable";
  }
}

export function ActivityTimelineRow({
  entry,
}: {
  readonly entry: ActivityTimelineEntry;
}) {
  const { fontScale } = useWindowDimensions();
  const largeText = fontScale >= 1.4;
  const copy = STATUS_COPY[entry.status];
  const identity =
    entry.kind === "native-transfer" ? "Native transfer" : "Contract call";
  const stale = entry.freshness === "stale";
  const unrefreshed = entry.freshness === "durable-only";
  const detail =
    entry.status === "monitoring-stopped" && entry.networkSubmission === "none"
      ? "Wren stopped checking after 30 days. No network submission is recorded."
      : unrefreshed && entry.status === "uncertain"
        ? "Submission outcome is uncertain. Network evidence was not refreshed."
        : unrefreshed && entry.status === "submitted"
          ? "Recorded as submitted locally. Network evidence was not refreshed."
          : copy.detail;
  const confirmationCopy =
    entry.confirmations === null
      ? ""
      : ` ${entry.confirmations.toString()} ${entry.confirmations === 1n ? "confirmation" : "confirmations"} observed.`;
  const evidenceIdentity = entry.transactionHash
    ? ` Transaction ${entry.transactionHash}.`
    : " Local review; no transaction hash.";
  const showDetail =
    stale ||
    entry.status === "uncertain" ||
    entry.status === "reorged" ||
    entry.status === "failed" ||
    entry.status === "monitoring-stopped";

  return (
    <View
      accessible
      accessibilityLabel={`${identity}. ${copy.label}. ${valueLabel(entry)} to ${entry.to}. ${networkLabel(entry.chainId)}. ${detail}${confirmationCopy}${evidenceIdentity}${stale ? " Last observed network evidence is shown." : ""}`}
      style={[styles.row, showDetail && styles.rowWithDetail]}
    >
      <View style={[styles.summary, largeText && styles.summaryLarge]}>
        <StatusTile status={entry.status} />
        <View
          style={[styles.summaryCopy, largeText && styles.summaryCopyLarge]}
        >
          <View style={styles.identity}>
            <View
              style={[styles.primaryLine, largeText && styles.primaryLineLarge]}
            >
              <Text style={styles.title}>{identity}</Text>
              <Text style={styles.amount}>{valueLabel(entry)}</Text>
            </View>
            <Text style={styles.context}>
              {networkLabel(entry.chainId)} · to {compact(entry.to)}
            </Text>
          </View>
          <View style={[styles.trailing, largeText && styles.trailingLarge]}>
            <Text
              style={[styles.status, { color: STATUS_TONES[entry.status] }]}
            >
              {copy.label}
            </Text>
            <Text style={styles.time}>{timeLabel(entry.updatedAt)}</Text>
          </View>
        </View>
      </View>
      {showDetail ? (
        <Text style={[styles.detail, largeText && styles.detailLarge]}>
          {detail}
          {confirmationCopy}
          {stale ? " Last observed network evidence is shown." : ""}
        </Text>
      ) : null}
    </View>
  );
}

function StatusTile({ status }: { readonly status: ActivityTimelineStatus }) {
  const tone = STATUS_TONES[status];
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={styles.tile}
    >
      <View style={styles.pixelGrid}>
        {STATUS_PIXELS[status].map((row, rowIndex) => (
          <View key={`${status}-row-${rowIndex}`} style={styles.pixelRow}>
            {[...row].map((pixel, columnIndex) => (
              <View
                key={`${status}-${rowIndex}-${columnIndex}`}
                style={[
                  styles.pixel,
                  pixel === "1" && { backgroundColor: tone },
                ]}
              />
            ))}
          </View>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    minHeight: 60,
    paddingVertical: wrenSpace[1],
  },
  rowWithDetail: { paddingBottom: wrenSpace[2] },
  summary: {
    alignItems: "center",
    flexDirection: "row",
    gap: wrenSpace[2],
    minHeight: 52,
  },
  summaryLarge: { alignItems: "flex-start" },
  summaryCopy: {
    alignItems: "center",
    flex: 1,
    flexDirection: "row",
    gap: wrenSpace[2],
    minWidth: 0,
  },
  summaryCopyLarge: { alignItems: "flex-start", flexDirection: "column" },
  identity: { flex: 1, gap: 2, minWidth: 0 },
  primaryLine: {
    alignItems: "baseline",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: wrenSpace[2],
  },
  primaryLineLarge: { alignItems: "flex-start", flexDirection: "column" },
  title: {
    color: wrenColors.textPrimary,
    fontFamily: wrenFonts.uiMedium,
    fontSize: 14,
    lineHeight: 18,
  },
  context: {
    color: wrenColors.textMuted,
    fontFamily: wrenFonts.uiRegular,
    fontSize: 12,
    lineHeight: 16,
  },
  trailing: { alignItems: "flex-end", flexShrink: 1, maxWidth: "46%" },
  trailingLarge: { alignItems: "flex-start", maxWidth: "100%" },
  status: {
    fontFamily: wrenFonts.uiSemibold,
    fontSize: 12,
    lineHeight: 16,
    textAlign: "right",
  },
  amount: {
    color: wrenColors.textPrimary,
    fontFamily: wrenFonts.monoMedium,
    fontSize: 12,
    lineHeight: 16,
  },
  detail: {
    ...wrenTextStyles.small,
    color: wrenColors.textMuted,
    fontSize: 12,
    lineHeight: 16,
    marginLeft: 36,
    marginTop: wrenSpace[1],
  },
  detailLarge: { marginLeft: 0 },
  time: {
    ...wrenTextStyles.caption,
    marginTop: 1,
    textAlign: "right",
  },
  tile: {
    alignItems: "center",
    backgroundColor: wrenColors.inset,
    borderColor: wrenColors.borderSubtle,
    borderWidth: 1,
    height: 28,
    justifyContent: "center",
    width: 28,
  },
  pixelGrid: { gap: 1, height: 14, width: 14 },
  pixelRow: { flexDirection: "row", gap: 1, height: 2 },
  pixel: { height: 2, width: 2 },
});
