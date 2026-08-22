import { useRef, type ComponentRef } from "react";
import {
  Animated,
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
  wrenSpace,
  wrenTargets,
  wrenTextScale,
  wrenTextStyles,
} from "../../design/wren";
import { compactAddress } from "../../design/addressPresentation";
import { WrenButton } from "../WrenButton";
import { useWrenPressFeedback } from "../useWrenPressFeedback";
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
      "Wren cannot confirm it was sent. Check the configured network before retrying.",
  },
  submitted: {
    label: "Submitted",
    detail: "Submission recorded. No receipt found yet.",
  },
  confirmed: {
    label: "Confirmed",
    detail:
      "Configured network reports a successful receipt. This does not prove finality.",
  },
  failed: {
    label: "Failed receipt",
    detail: "The network reported a failed receipt.",
  },
  reorged: {
    label: "Network record changed",
    detail:
      "Earlier network receipt changed or disappeared. Status is uncertain.",
  },
  interrupted: {
    label: "Canceled",
    detail: "No transaction was signed or sent.",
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
  approved: ["00000", "00001", "10010", "01100", "00000"],
  rejected: ["00000", "00000", "11111", "00000", "00000"],
  unavailable: ["01110", "10001", "00100", "00000", "00100"],
});

function valueLabel(
  entry: ActivityTimelineEntry,
  valuesHidden: boolean,
): string {
  if (valuesHidden) return "Amount hidden";
  if (entry.kind === "incoming-erc20") {
    return "Token received · raw amount in details";
  }
  if (entry.kind === "walletconnect-request") return "No transaction amount";
  if (entry.kind === "erc20-transfer") {
    return "Token sent · raw amount in details";
  }
  if (entry.kind === "eip7702-revocation") return "Zero-value self-call";
  const symbol = activityNativeSymbol(entry.chainId);
  const exact = formatBaseUnits(entry.valueBaseUnits, 18);
  return `${exact} ${symbol}`;
}

function identityLabel(entry: ActivityTimelineEntry): string {
  if (entry.kind === "walletconnect-request") {
    return entry.methodClass === "personal-sign"
      ? "WalletConnect signature"
      : entry.methodClass === "eip712"
        ? "WalletConnect typed-data signature"
        : entry.methodClass === "send-transaction"
          ? "WalletConnect transaction"
          : entry.methodClass === "wallet-call"
            ? "WalletConnect calls"
            : entry.methodClass === "chain"
              ? "WalletConnect network"
              : "WalletConnect account";
  }
  if (entry.kind === "incoming-erc20") return "Token received";
  if (entry.kind === "native-transfer") return "Send";
  if (entry.kind === "erc20-transfer") return "Send";
  if (entry.kind === "eip7702-revocation") return "Delegation revocation";
  if (entry.kind === "earn-workflow-step") return "Earn step";
  return "Contract call";
}

function recipient(entry: ActivityTimelineEntry): string {
  if (entry.kind === "walletconnect-request") return entry.accountAddress;
  if (entry.kind === "incoming-erc20") return entry.contractAddress;
  if (entry.kind === "erc20-transfer") return entry.token.recipient;
  if (entry.kind === "eip7702-revocation") return entry.authority;
  return entry.to;
}

function contextLabel(entry: ActivityTimelineEntry): string {
  if (entry.kind === "incoming-erc20") {
    return `${activityNetworkLabel(entry.chainId)} · token contract ${compactAddress(entry.contractAddress)}`;
  }
  if (entry.kind === "walletconnect-request") {
    return `${activityNetworkLabel(entry.chainId)} · account ${compactAddress(entry.accountAddress)}`;
  }
  return `${activityNetworkLabel(entry.chainId)} · to ${compactAddress(recipient(entry))}`;
}

function accessibilityContextLabel(entry: ActivityTimelineEntry): string {
  if (entry.kind === "incoming-erc20") {
    return `${activityNetworkLabel(entry.chainId)} · full token contract ${entry.contractAddress}`;
  }
  if (entry.kind === "walletconnect-request") {
    return `${activityNetworkLabel(entry.chainId)} · full account ${entry.accountAddress}`;
  }
  return `${activityNetworkLabel(entry.chainId)} · full recipient ${recipient(entry)}`;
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
  archived = false,
  entry,
  onArchive,
  onOpen,
  onCheckStatus,
  onRetryIdenticalBytes,
  onRestore,
  onSubmitSigned,
  checkedAfterReconciliation = false,
  recoveryAction,
  recoveryDisabled = false,
  valuesHidden = true,
}: {
  readonly archived?: boolean;
  readonly entry: ActivityTimelineEntry;
  readonly onArchive?: (entry: ActivityTimelineEntry) => void;
  readonly onOpen: (operationId: string) => void;
  readonly onCheckStatus?: (operationId: string) => void;
  readonly onRetryIdenticalBytes?: (
    operationId: string,
    launcher: unknown,
  ) => void;
  readonly onRestore?: (operationId: string) => void;
  readonly onSubmitSigned?: (operationId: string) => void;
  readonly checkedAfterReconciliation?: boolean;
  readonly recoveryAction?: "check" | "retry" | "submit";
  readonly recoveryDisabled?: boolean;
  readonly valuesHidden?: boolean;
}) {
  const retryLauncherRef = useRef<ComponentRef<typeof Pressable>>(null);
  const pressFeedback = useWrenPressFeedback(recoveryDisabled);
  const { fontScale } = useWindowDimensions();
  const largeText = fontScale >= wrenTextScale.extraLarge;
  const copy = STATUS_COPY[entry.status];
  const identity = identityLabel(entry);
  const transactionEntry =
    entry.kind !== "walletconnect-request" && entry.kind !== "incoming-erc20";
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
  const showSignedAction =
    transactionEntry &&
    entry.kind !== "earn-workflow-step" &&
    entry.status === "signed" &&
    onSubmitSigned !== undefined;
  const showUncertainActions =
    transactionEntry &&
    entry.kind !== "earn-workflow-step" &&
    entry.status === "uncertain" &&
    onCheckStatus !== undefined &&
    onRetryIdenticalBytes !== undefined;
  const showRecovery = showSignedAction || showUncertainActions;
  const canArchive =
    transactionEntry &&
    entry.kind !== "earn-workflow-step" &&
    (entry.status === "interrupted" ||
      entry.status === "confirmed" ||
      entry.status === "failed" ||
      (entry.status === "monitoring-stopped" &&
        entry.networkSubmission === "recorded"));
  const accessibilityLabel = `${identity}. ${copy.label}. ${valueLabel(entry, valuesHidden)}. ${accessibilityContextLabel(entry)}. ${detail}${confirmationCopy}${evidenceIdentity}${stale ? " Last observed network evidence is shown." : ""}`;
  const summary = (
    <>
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
              <Text style={styles.amount}>
                {valueLabel(entry, valuesHidden)}
              </Text>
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
      {transactionEntry ? (
        <AnimatedPressable
          accessibilityHint="Opens transaction details"
          accessibilityLabel={accessibilityLabel}
          accessibilityRole="button"
          accessibilityState={{ disabled: recoveryDisabled }}
          disabled={recoveryDisabled}
          onPress={() => onOpen(entry.operationId)}
          onPressIn={pressFeedback.onPressIn}
          onPressOut={pressFeedback.onPressOut}
          style={[
            styles.summaryPressable,
            recoveryDisabled && styles.summaryDisabled,
            pressFeedback.style,
            pressFeedback.pressed && styles.pressed,
          ]}
        >
          {summary}
        </AnimatedPressable>
      ) : (
        <View
          accessible
          accessibilityLabel={accessibilityLabel}
          style={styles.summaryPressable}
        >
          {summary}
        </View>
      )}
      {showRecovery ? (
        <View style={[styles.recovery, largeText && styles.recoveryLarge]}>
          <Text accessibilityRole="header" style={styles.recoveryTitle}>
            {showSignedAction
              ? "Signed transaction ready"
              : "Transaction needs review"}
          </Text>
          <Text style={styles.recoveryMessage}>
            {showSignedAction
              ? "Submit the saved signed transaction. Wren will not ask you to sign again."
              : checkedAfterReconciliation
                ? "No evidence for the exact hash was found. Retry only the same signed transaction."
                : "Check the exact transaction hash before retrying."}
          </Text>
          {entry.transactionHash ? (
            <Text
              accessible
              accessibilityLabel={`Full transaction hash ${entry.transactionHash}`}
              selectable
              style={styles.hash}
            >
              Transaction hash {entry.transactionHash}
            </Text>
          ) : null}
          {showSignedAction ? (
            <WrenButton
              busy={recoveryAction === "submit"}
              busyLabel="Submitting saved transaction…"
              disabled={recoveryDisabled}
              label="Submit signed transaction"
              onPress={() => onSubmitSigned(entry.operationId)}
            />
          ) : null}
          {showUncertainActions ? (
            <View style={styles.recoveryActions}>
              <WrenButton
                busy={recoveryAction === "check"}
                busyLabel="Checking status…"
                disabled={recoveryDisabled}
                label="Check status"
                onPress={() => onCheckStatus(entry.operationId)}
                variant="secondary"
              />
              {checkedAfterReconciliation ? (
                <WrenButton
                  busy={recoveryAction === "retry"}
                  busyLabel="Retrying identical bytes…"
                  disabled={recoveryDisabled}
                  label="Retry same signed transaction"
                  onPress={() =>
                    onRetryIdenticalBytes(
                      entry.operationId,
                      retryLauncherRef.current,
                    )
                  }
                  ref={retryLauncherRef}
                  variant="danger"
                />
              ) : null}
            </View>
          ) : null}
        </View>
      ) : null}
      {archived && onRestore ? (
        <View style={styles.archiveAction}>
          <WrenButton
            label="Restore to Activity"
            onPress={() => onRestore(entry.operationId)}
            variant="secondary"
          />
        </View>
      ) : canArchive && onArchive ? (
        <View style={styles.archiveAction}>
          <WrenButton
            label="Archive"
            onPress={() => onArchive(entry)}
            variant="secondary"
          />
        </View>
      ) : null}
    </View>
  );
}

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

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
    marginBottom: wrenSpace[1],
    minHeight: 56,
    paddingVertical: wrenSpace[1],
  },
  rowWithDetail: { paddingBottom: wrenSpace[2] },
  recovery: {
    backgroundColor: wrenColors.inset,
    borderColor: wrenColors.borderSubtle,
    borderRadius: 8,
    borderWidth: 1,
    gap: wrenSpace[2],
    marginBottom: wrenSpace[3],
    marginLeft: 36,
    marginTop: wrenSpace[2],
    padding: wrenSpace[3],
  },
  recoveryLarge: { marginLeft: 0 },
  archiveAction: { paddingTop: wrenSpace[2] },
  recoveryTitle: {
    ...wrenTextStyles.body,
    color: wrenColors.textPrimary,
    fontFamily: wrenFonts.uiSemibold,
  },
  recoveryMessage: {
    ...wrenTextStyles.small,
    color: wrenColors.textSecondary,
  },
  recoveryActions: { gap: wrenSpace[2] },
  hash: {
    ...wrenTextStyles.mono,
    color: wrenColors.textMuted,
  },
  summary: {
    alignItems: "center",
    flexDirection: "row",
    gap: wrenSpace[2],
    minHeight: 52,
  },
  summaryPressable: { minHeight: wrenTargets.action },
  summaryDisabled: { opacity: 0.56 },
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
  pressed: { opacity: 0.62 },
});
