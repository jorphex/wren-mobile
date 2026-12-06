import { memo } from "react";
import {
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";

import type {
  ActivityTimelineEntry,
  ActivityTimelineStatus,
} from "../../application/activityTimeline";
import { formatBaseUnits } from "../../domain/balance";
import {
  wrenColors,
  wrenFonts,
  wrenRadii,
  wrenSpace,
  wrenTargets,
  wrenTextScale,
  wrenTextStyles,
} from "../../design/wren";
import { compactAddress } from "../../design/addressPresentation";
import { WrenIcon, type WrenIconName } from "../WrenIcon";
import { WrenPendingPulse } from "../WrenPendingPulse";
import { activityTokenAmountLabel } from "./activityAssetPresentation";
import {
  activityNativeSymbol,
  activityNetworkLabel,
} from "./activityNetworkPresentation";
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
    detail:
      "Wren couldn’t confirm it was sent. Check the network before retrying.",
  },
  submitted: {
    label: "Submitted",
    detail: "Sent to the network. Waiting for confirmation.",
  },
  confirmed: {
    label: "Confirmed",
    detail: "Confirmed on the network.",
  },
  failed: {
    label: "Failed",
    detail: "The transaction failed on the network.",
  },
  reorged: {
    label: "Network record changed",
    detail: "Earlier confirmation changed or disappeared. Status is uncertain.",
  },
  interrupted: {
    label: "Closed",
    detail: "Canceled before signing.",
  },
  "monitoring-stopped": {
    label: "Monitoring stopped",
    detail: "Wren stopped monitoring after 30 days.",
  },
  approved: {
    label: "Approved",
    detail: "Request settled through WalletConnect.",
  },
  rejected: { label: "Declined", detail: "Request was declined." },
  unavailable: {
    label: "Unavailable",
    detail: "Request could not be authorized.",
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
    approved: wrenColors.success,
    rejected: wrenColors.textMuted,
    unavailable: wrenColors.warning,
  });

const STATUS_ICONS: Readonly<Record<ActivityTimelineStatus, WrenIconName>> =
  Object.freeze({
    signed: "key",
    uncertain: "alert",
    submitted: "send",
    confirmed: "check",
    failed: "close",
    reorged: "refresh",
    interrupted: "pause",
    "monitoring-stopped": "eye-off",
    approved: "check",
    rejected: "close",
    unavailable: "info",
  });

function valueLabel(
  entry: ActivityTimelineEntry,
  valuesHidden: boolean,
): string {
  if (entry.kind === "onchain" && entry.valueBaseUnits === 0n) return "";
  if (valuesHidden) return "Amount hidden";
  if (entry.kind === "incoming-erc20") {
    return activityTokenAmountLabel({
      amountBaseUnits: entry.amountBaseUnits,
      chainId: entry.chainId,
      contractAddress: entry.contractAddress,
    });
  }
  if (entry.kind === "walletconnect-request") return "No transaction amount";
  if (entry.kind === "erc20-transfer") {
    return activityTokenAmountLabel({
      amountBaseUnits: entry.token.amountBaseUnits,
      chainId: entry.chainId,
      contractAddress: entry.token.contractAddress,
    });
  }
  if (entry.kind === "eip7702-revocation") return "Remove delegation";
  if (
    (entry.kind === "contract-call" ||
      entry.kind === "contract-deployment" ||
      entry.kind === "earn-workflow-step") &&
    entry.valueBaseUnits === 0n
  ) {
    return "";
  }
  const symbol = activityNativeSymbol(entry.chainId);
  const exact = formatBaseUnits(entry.valueBaseUnits, 18);
  return `${exact} ${symbol}`;
}

function identityLabel(entry: ActivityTimelineEntry): string {
  if (entry.status === "interrupted") return "Canceled review";
  if (entry.kind === "walletconnect-request") {
    return entry.methodClass === "personal-sign"
      ? "App signature"
      : entry.methodClass === "eip712"
        ? "App structured signature"
        : entry.methodClass === "send-transaction"
          ? "App transaction"
          : entry.methodClass === "wallet-call"
            ? "App batch request"
            : entry.methodClass === "chain"
              ? "App network switch"
              : "App connection";
  }
  if (entry.kind === "incoming-erc20") return "Token received";
  if (entry.kind === "onchain") return entry.action;
  if (entry.kind === "native-transfer") return "Send";
  if (entry.kind === "erc20-transfer") return "Send";
  if (entry.kind === "eip7702-revocation") return "Delegation removal";
  if (entry.kind === "earn-workflow-step") return "Earn step";
  if (entry.kind === "contract-deployment") return "Contract deployment";
  return entry.action ?? "Contract call";
}

function recipient(entry: ActivityTimelineEntry): string {
  if (entry.kind === "walletconnect-request") return entry.accountAddress;
  if (entry.kind === "incoming-erc20") return entry.contractAddress;
  if (entry.kind === "erc20-transfer") return entry.token.recipient;
  if (entry.kind === "eip7702-revocation") return entry.authority;
  return entry.to ?? entry.from;
}

function contextLabel(entry: ActivityTimelineEntry): string {
  if (entry.kind === "onchain" || entry.kind === "incoming-erc20")
    return `Outside Wren · ${activityNetworkLabel(entry.chainId)}`;
  if (entry.kind === "walletconnect-request") {
    return `${activityNetworkLabel(entry.chainId)} · account ${compactAddress(entry.accountAddress)}`;
  }
  return `${activityNetworkLabel(entry.chainId)} · to ${compactAddress(recipient(entry))}`;
}

function accessibilityContextLabel(entry: ActivityTimelineEntry): string {
  if (entry.kind === "onchain") return contextLabel(entry);
  if (entry.kind === "incoming-erc20") {
    return `${contextLabel(entry)} · full token contract ${entry.contractAddress}`;
  }
  if (entry.kind === "walletconnect-request") {
    return `${activityNetworkLabel(entry.chainId)} · full account ${entry.accountAddress}`;
  }
  return `${activityNetworkLabel(entry.chainId)} · full recipient ${recipient(entry)}`;
}

const ACTIVITY_TIME_FORMAT = (() => {
  try {
    return new Intl.DateTimeFormat(undefined, {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  } catch {
    return undefined;
  }
})();

function timeLabel(milliseconds: number): string {
  try {
    const date = new Date(milliseconds);
    if (Number.isNaN(date.getTime())) return "Time unavailable";
    return ACTIVITY_TIME_FORMAT
      ? ACTIVITY_TIME_FORMAT.format(date)
      : date.toLocaleString();
  } catch {
    return "Time unavailable";
  }
}

export const ActivityTimelineRow = memo(function ActivityTimelineRow({
  entry,
  onOpen,
  valuesHidden = true,
}: {
  readonly entry: ActivityTimelineEntry;
  readonly onOpen: (operationId: string) => void;
  readonly valuesHidden?: boolean;
}) {
  const { fontScale } = useWindowDimensions();
  const largeText = fontScale >= wrenTextScale.extraLarge;
  const copy = STATUS_COPY[entry.status];
  const identity = identityLabel(entry);
  const value = valueLabel(entry, valuesHidden);
  const transactionEntry =
    entry.kind !== "walletconnect-request" &&
    entry.kind !== "incoming-erc20" &&
    entry.kind !== "onchain";
  const canOpen = entry.kind !== "walletconnect-request";
  const stale = entry.freshness === "stale";
  const unrefreshed = entry.freshness === "durable-only";
  const detail =
    transactionEntry &&
    entry.status === "monitoring-stopped" &&
    entry.networkSubmission === "none"
      ? "Wren stopped monitoring after 30 days. No network submission is recorded."
      : unrefreshed && entry.status === "uncertain"
        ? "Submission outcome is uncertain. Wren has not refreshed network evidence."
        : unrefreshed && entry.status === "submitted"
          ? "Recorded as submitted on this device. Wren has not refreshed network evidence."
          : copy.detail;
  const confirmationCopy =
    !transactionEntry || entry.confirmations === null
      ? ""
      : ` ${entry.confirmations.toString()} ${entry.confirmations === 1n ? "confirmation" : "confirmations"} observed.`;
  const evidenceIdentity = !transactionEntry
    ? entry.kind === "incoming-erc20"
      ? " Confirmed log facts were read from the configured RPC."
      : entry.kind === "onchain"
        ? " This transaction was observed onchain."
        : " Stored without request contents or app identity."
    : entry.transactionHash
      ? " A transaction hash is recorded."
      : " Local review; no transaction hash.";
  const showDetail =
    stale ||
    entry.status === "uncertain" ||
    entry.status === "reorged" ||
    entry.status === "failed" ||
    entry.status === "monitoring-stopped";
  const accessibilityLabel = `${identity}. ${copy.label}.${value ? ` ${value}.` : ""} ${accessibilityContextLabel(entry)}. ${detail}${confirmationCopy}${evidenceIdentity}${stale ? " Last observed network evidence is shown." : ""}`;
  const summary = (
    <>
      <View style={[styles.summary, largeText && styles.summaryLarge]}>
        <StatusTile entry={entry} />
        <View
          style={[styles.summaryCopy, largeText && styles.summaryCopyLarge]}
        >
          <View style={styles.identity}>
            <View
              style={[styles.primaryLine, largeText && styles.primaryLineLarge]}
            >
              <Text style={styles.title}>{identity}</Text>
              {value ? <Text style={styles.amount}>{value}</Text> : null}
            </View>
            <Text style={styles.context}>{contextLabel(entry)}</Text>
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
        {canOpen ? (
          <WrenIcon
            accessibilityElementsHidden
            color={wrenColors.textMuted}
            importantForAccessibility="no-hide-descendants"
            name="chevron-right"
            size={16}
          />
        ) : null}
      </View>
      {showDetail ? (
        <Text style={[styles.detail, largeText && styles.detailLarge]}>
          {detail}
          {confirmationCopy}
          {stale ? " Last observed network evidence is shown." : ""}
        </Text>
      ) : null}
    </>
  );

  return (
    <View style={[styles.row, showDetail && styles.rowWithDetail]}>
      {canOpen ? (
        <Pressable
          accessibilityHint="Opens transaction details"
          accessibilityLabel={accessibilityLabel}
          accessibilityRole="button"
          onPress={() => onOpen(entry.operationId)}
          style={({ pressed }) => [
            styles.summaryPressable,
            pressed && styles.pressed,
          ]}
        >
          {summary}
        </Pressable>
      ) : (
        <View
          accessible
          accessibilityLabel={accessibilityLabel}
          style={styles.summaryPressable}
        >
          {summary}
        </View>
      )}
    </View>
  );
});

function StatusTile({ entry }: { readonly entry: ActivityTimelineEntry }) {
  const status = entry.status;
  const tone = STATUS_TONES[status];
  const ordinary = status === "confirmed" || status === "submitted";
  const icon = ordinary
    ? entry.kind === "incoming-erc20"
      ? "receive"
      : entry.kind === "native-transfer" || entry.kind === "erc20-transfer"
        ? "send"
        : STATUS_ICONS[status]
    : STATUS_ICONS[status];
  return (
    <WrenPendingPulse
      active={status === "submitted" && entry.freshness === "fresh"}
    >
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={styles.tile}
      >
        <WrenIcon color={tone} name={icon} size={18} />
      </View>
    </WrenPendingPulse>
  );
}

const styles = StyleSheet.create({
  row: {
    minHeight: 56,
    paddingHorizontal: wrenSpace[3],
    paddingVertical: wrenSpace[2],
  },
  rowWithDetail: { paddingBottom: wrenSpace[2] },
  summary: {
    alignItems: "center",
    flexDirection: "row",
    gap: wrenSpace[2],
    minHeight: 52,
  },
  summaryPressable: { minHeight: wrenTargets.action },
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
    gap: wrenSpace[1],
  },
  primaryLineLarge: { alignItems: "flex-start", flexDirection: "column" },
  title: {
    color: wrenColors.textPrimary,
    fontFamily: wrenFonts.uiMedium,
    fontSize: 13,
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
    fontSize: 14,
    lineHeight: 20,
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
    backgroundColor: wrenColors.elevated,
    borderRadius: wrenRadii.icon,
    height: 34,
    justifyContent: "center",
    width: 34,
  },
  pressed: { opacity: 0.62 },
});
