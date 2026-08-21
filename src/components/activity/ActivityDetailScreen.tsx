import type { ReactNode, RefObject } from "react";
import { StyleSheet, Text, View } from "react-native";

import type {
  ActivityDetail,
  ActivityDetailSnapshot,
} from "../../application/activityDetail";
import type { Eip7702ClearanceViewState } from "../../application/useEip7702Clearance";
import { formatBaseUnits } from "../../domain/balance";
import { findReviewedTokenCatalogEntry } from "../../domain/reviewedTokenCatalog";
import {
  wrenColors,
  wrenFonts,
  wrenSpace,
  wrenTextStyles,
} from "../../design/wren";
import { WrenButton } from "../WrenButton";
import { MASKED_BALANCE_VALUE } from "../assets/useBalancePrivacyPresentation";
import { WrenScreen } from "../WrenScreen";
import { WrenStateView } from "../WrenStateView";

export function ActivityDetailScreen({
  copyFeedback,
  copyFailure,
  eip7702Clearance,
  onBack,
  onCopy,
  onRefresh,
  snapshot,
  tokenPresentation,
  titleRef,
  valuesHidden = true,
}: Readonly<{
  copyFeedback?: "From" | "To" | "Transaction hash" | undefined;
  copyFailure?: string | undefined;
  eip7702Clearance: Eip7702ClearanceViewState;
  onBack: () => void;
  onCopy: (value: string, label: "From" | "To" | "Transaction hash") => void;
  onRefresh: () => void;
  snapshot: ActivityDetailSnapshot;
  tokenPresentation?: Readonly<{
    decimals: number;
    symbol: string;
    unverified?: boolean;
  }>;
  titleRef: RefObject<Text | null>;
  valuesHidden?: boolean;
}>) {
  return (
    <WrenScreen
      hero={<DetailTitle titleRef={titleRef} />}
      onBack={onBack}
      subtitle="Local facts and configured-network evidence are separate."
      title="Transaction details"
    >
      {snapshot.phase === "loading" ? <LoadingState /> : null}
      {snapshot.phase === "private" ? <PrivateState /> : null}
      {snapshot.phase === "missing" ? <MissingState onBack={onBack} /> : null}
      {snapshot.phase === "error" ? <ErrorState onRefresh={onRefresh} /> : null}
      {snapshot.phase === "ready" || snapshot.phase === "stale" ? (
        snapshot.detail ? (
          <DetailContent
            copyFeedback={copyFeedback}
            copyFailure={copyFailure}
            detail={snapshot.detail}
            eip7702Clearance={eip7702Clearance}
            onCopy={onCopy}
            refreshedAtMs={snapshot.refreshedAtMs}
            {...(tokenPresentation === undefined ? {} : { tokenPresentation })}
            valuesHidden={valuesHidden}
          />
        ) : (
          <ErrorState onRefresh={onRefresh} />
        )
      ) : null}
    </WrenScreen>
  );
}

function DetailTitle({
  titleRef,
}: Readonly<{ titleRef: RefObject<Text | null> }>) {
  return (
    <View style={styles.titleBlock}>
      <Text accessibilityRole="header" ref={titleRef} style={styles.title}>
        Transaction details
      </Text>
      <Text style={styles.subtitle}>
        Local facts and configured-network evidence are separate.
      </Text>
    </View>
  );
}

function LoadingState() {
  return (
    <WrenStateView
      icon="activity"
      kind="loading"
      message="Reading transaction facts on this device."
      title="Loading transaction…"
    />
  );
}

function PrivateState() {
  return (
    <WrenStateView
      icon="activity"
      message="Transaction details are hidden while Wren is inactive."
      title="Transaction hidden"
    />
  );
}

function MissingState({ onBack }: Readonly<{ onBack: () => void }>) {
  return (
    <WrenStateView
      actionLabel="Back to Activity"
      icon="activity"
      kind="error"
      message="This transaction is no longer available on this device."
      onAction={onBack}
      title="Transaction unavailable"
    />
  );
}

function ErrorState({ onRefresh }: Readonly<{ onRefresh: () => void }>) {
  return (
    <WrenStateView
      actionLabel="Try again"
      icon="alert"
      kind="error"
      message="Transaction details could not be read. Nothing was changed."
      onAction={onRefresh}
      title="Transaction unavailable"
    />
  );
}

function DetailContent({
  copyFeedback,
  copyFailure,
  detail,
  eip7702Clearance,
  onCopy,
  refreshedAtMs,
  tokenPresentation,
  valuesHidden,
}: Readonly<{
  copyFeedback?: "From" | "To" | "Transaction hash" | undefined;
  copyFailure?: string | undefined;
  detail: ActivityDetail;
  eip7702Clearance: Eip7702ClearanceViewState;
  onCopy: (value: string, label: "From" | "To" | "Transaction hash") => void;
  refreshedAtMs: number | null;
  tokenPresentation?: Readonly<{
    decimals: number;
    symbol: string;
    unverified?: boolean;
  }>;
  valuesHidden: boolean;
}>) {
  const local = detail.local;
  const recipient = local.erc20?.recipient ?? local.to;
  const failedOrReorged =
    detail.status === "failed" || detail.status === "reorged";
  const nativeValue = nativeValueLabel(
    detail.chain.nativeCurrency,
    local.nativeValueBaseUnits,
    valuesHidden,
  );
  const reviewedToken = local.erc20
    ? findReviewedTokenCatalogEntry(local.chainId, local.erc20.tokenContract)
    : undefined;
  const tokenMetadata = tokenPresentation ?? reviewedToken?.definition;
  const tokenValue =
    local.erc20 && tokenMetadata
      ? assetValueLabel(
          local.erc20.amountBaseUnits,
          tokenMetadata.decimals,
          tokenMetadata.symbol,
          valuesHidden,
        )
      : undefined;

  return (
    <View style={styles.flow}>
      <View style={styles.outcomeHero}>
        <Text style={styles.eyebrow}>Outcome</Text>
        <Text style={styles.outcome}>{outcomeLabel(detail.status)}</Text>
        <Text
          accessibilityLiveRegion={failedOrReorged ? "assertive" : undefined}
          accessibilityRole={failedOrReorged ? "alert" : undefined}
          style={styles.outcomeNote}
        >
          {outcomeDescription(detail.status)}
        </Text>
      </View>

      <DetailSection title="Transfer and call facts">
        <Fact label="Type" value={kindLabel(local.kind)} />
        <CopyFact
          copied={copyFeedback === "From"}
          label="From"
          onCopy={onCopy}
          value={local.from}
        />
        <CopyFact
          copied={copyFeedback === "To"}
          label="To"
          onCopy={onCopy}
          value={recipient}
        />
        <Fact
          label="Native value"
          mono={nativeValue.mono}
          value={nativeValue.value}
        />
        {local.erc20 ? (
          <>
            <Fact
              label="Token amount"
              mono={tokenValue !== undefined}
              value={
                tokenValue ??
                (valuesHidden
                  ? MASKED_BALANCE_VALUE
                  : "Metadata unavailable · raw amount in Technical details")
              }
            />
            {tokenPresentation?.unverified ? (
              <Text style={styles.evidenceNote}>
                Token symbol and decimals were added locally and are not
                verified by Wren.
              </Text>
            ) : null}
          </>
        ) : null}
      </DetailSection>

      {local.kind === "eip7702-revocation" ? (
        <DetailSection title="Delegation clearance">
          {eip7702Clearance.phase === "ready" ? (
            <>
              <Fact
                label="Receipt"
                value={
                  eip7702Clearance.evidence.receipt === "successful"
                    ? "Successful"
                    : "Failed"
                }
              />
              <Fact
                label="Delegation"
                value={
                  eip7702Clearance.evidence.clearance === "cleared"
                    ? "Cleared at receipt block"
                    : "Code remains at receipt block"
                }
              />
              <Text style={styles.evidenceNote}>
                Receipt outcome and account-code clearance are checked
                separately on the configured network.
              </Text>
            </>
          ) : (
            <Text style={styles.evidenceNote}>
              {eip7702Clearance.phase === "loading"
                ? "Checking receipt and account code at the same canonical block…"
                : "Clearance unverified. No current canonical empty-code proof is shown."}
            </Text>
          )}
        </DetailSection>
      ) : null}

      <DetailSection title="Configured-network evidence">
        <Fact label="Network" value={detail.chain.name} />
        <Fact
          label="Network status"
          value={
            detail.chain.availability === "enabled"
              ? networkStatusLabel(detail.freshness)
              : networkAvailabilityLabel(detail.chain.availability)
          }
        />
        <Text accessibilityLiveRegion="polite" style={styles.evidenceNote}>
          {networkEvidenceCopy(
            detail.chain.availability,
            detail.freshness,
            refreshedAtMs,
          )}
        </Text>
        {detail.chain.availability === "enabled" && detail.receipt ? (
          <View style={styles.facts}>
            <Fact
              label="Receipt result"
              value={
                detail.receipt.status === 1
                  ? "Successful receipt"
                  : "Failed receipt"
              }
            />
            <Fact
              label="Receipt block"
              mono
              value={receiptBlockNumber(detail.receipt.blockNumber)}
            />
            <Fact
              label="Receipt block hash"
              mono
              value={detail.receipt.blockHash}
            />
            <Fact
              label="Confirmations"
              value={String(detail.receipt.confirmations)}
            />
            <Text style={styles.evidenceNote}>
              Receipt and confirmations do not prove finality.
            </Text>
          </View>
        ) : null}
      </DetailSection>

      <DetailSection title="Technical details">
        <Fact label="Profile" value={local.profile} />
        <Fact label="Chain" value={local.chainId} />
        <Fact
          label="Raw native value"
          mono
          value={
            valuesHidden
              ? MASKED_BALANCE_VALUE
              : String(local.nativeValueBaseUnits)
          }
        />
        <Fact label="Nonce" value={String(local.nonce)} />
        <Fact label="Gas limit" value={String(local.gasLimit)} />
        <Fact
          label="Maximum fee per gas"
          value={
            valuesHidden ? MASKED_BALANCE_VALUE : String(local.maxFeePerGas)
          }
        />
        <Fact
          label="Priority fee per gas"
          value={
            valuesHidden
              ? MASKED_BALANCE_VALUE
              : String(local.maxPriorityFeePerGas)
          }
        />
        <Fact
          label="Raw maximum fee reserve"
          value={
            valuesHidden
              ? MASKED_BALANCE_VALUE
              : String(local.maxFeeReserveBaseUnits)
          }
        />
        <Fact label="Calldata bytes" value={String(local.calldataByteCount)} />
        {local.erc20 ? (
          <>
            <Fact
              label="Raw token amount"
              mono
              value={
                valuesHidden
                  ? MASKED_BALANCE_VALUE
                  : String(local.erc20.amountBaseUnits)
              }
            />
            <Fact
              label="Token contract"
              mono
              value={local.erc20.tokenContract}
            />
          </>
        ) : null}
        {local.calldataSelector ? (
          <Fact label="Calldata selector" mono value={local.calldataSelector} />
        ) : null}
        <Fact label="Created" value={timeLabel(local.createdAt)} />
        <Fact label="Last updated" value={timeLabel(local.updatedAt)} />
        {local.transactionHash ? (
          <CopyFact
            copied={copyFeedback === "Transaction hash"}
            label="Transaction hash"
            onCopy={onCopy}
            value={local.transactionHash}
          />
        ) : null}
      </DetailSection>

      {copyFeedback ? (
        <Text accessibilityLiveRegion="polite" style={styles.copyNotice}>
          {copyFeedbackMessage(copyFeedback)}
        </Text>
      ) : null}
      {copyFailure ? (
        <Text
          accessibilityLiveRegion="assertive"
          accessibilityRole="alert"
          style={styles.copyFailure}
        >
          {copyFailure}
        </Text>
      ) : null}
    </View>
  );
}

function DetailSection({
  children,
  title,
}: Readonly<{ children: ReactNode; title: string }>) {
  return (
    <View style={styles.section}>
      <Text accessibilityRole="header" style={styles.sectionTitle}>
        {title}
      </Text>
      <View style={styles.facts}>{children}</View>
    </View>
  );
}

function Fact({
  label,
  mono = false,
  value,
}: Readonly<{ label: string; mono?: boolean; value: string }>) {
  return (
    <View style={styles.fact}>
      <Text style={styles.factLabel}>{label}</Text>
      <Text selectable style={[styles.factValue, mono && styles.mono]}>
        {value}
      </Text>
    </View>
  );
}

function CopyFact({
  copied,
  label,
  onCopy,
  value,
}: Readonly<{
  copied: boolean;
  label: "From" | "To" | "Transaction hash";
  onCopy: (value: string, label: "From" | "To" | "Transaction hash") => void;
  value: string;
}>) {
  return (
    <View style={styles.copyFact}>
      <Fact label={label} mono value={value} />
      <WrenButton
        accessibilityHint={copyControlCopy(label).hint}
        label={
          copied ? copyControlCopy(label).copied : copyControlCopy(label).action
        }
        onPress={() => onCopy(value, label)}
        variant="secondary"
      />
    </View>
  );
}

function nativeValueLabel(
  currency: ActivityDetail["chain"]["nativeCurrency"],
  value: bigint,
  hidden: boolean,
): Readonly<{ mono: boolean; value: string }> {
  if (hidden) return { mono: true, value: MASKED_BALANCE_VALUE };
  if (!currency)
    return {
      mono: false,
      value: "Metadata unavailable · raw value in Technical details",
    };
  return {
    mono: true,
    value: assetValueLabel(value, currency.decimals, currency.symbol, false),
  };
}

function assetValueLabel(
  value: bigint,
  decimals: number,
  symbol: string,
  hidden: boolean,
): string {
  return hidden
    ? MASKED_BALANCE_VALUE
    : `${formatBaseUnits(value, decimals)} ${symbol}`;
}

function kindLabel(kind: ActivityDetail["local"]["kind"]): string {
  if (kind === "native-transfer") return "Native transfer";
  if (kind === "erc20-transfer") return "Token transfer";
  if (kind === "eip7702-revocation") return "Delegation removal";
  if (kind === "earn-workflow-step") return "Earn step";
  return "Contract call";
}

function outcomeLabel(status: ActivityDetail["status"]): string {
  if (status === "interrupted") return "Review cancelled";
  if (status === "monitoring-stopped") return "Monitoring stopped";
  if (status === "confirmed") return "Successful receipt";
  if (status === "failed") return "Failed receipt";
  if (status === "reorged") return "Receipt reorganization observed";
  if (status === "submitted") return "Sent to network";
  if (status === "uncertain") return "Submission uncertain";
  return "Signed locally";
}

function outcomeDescription(status: ActivityDetail["status"]): string {
  if (status === "interrupted") return "No transaction was signed or sent.";
  if (status === "monitoring-stopped")
    return "Wren stopped monitoring after 30 days. No current network evidence is shown.";
  if (status === "confirmed")
    return "The configured network reported a successful receipt. This does not imply finality.";
  if (status === "failed")
    return "The configured network reported a failed receipt. This does not imply finality.";
  if (status === "reorged")
    return "An earlier receipt changed or disappeared on the configured network. Status is uncertain.";
  if (status === "submitted")
    return "The local record says the transaction was sent. No receipt has been found yet.";
  if (status === "uncertain")
    return "The submission result is uncertain. No failure is implied. Recovery options are on the Activity list.";
  return "The local record contains signed transaction facts. No network submission is recorded. Submission options are on the Activity list.";
}

function networkStatusLabel(freshness: ActivityDetail["freshness"]): string {
  if (freshness === "fresh") return "Fresh observation";
  if (freshness === "stale") return "Stale observation";
  if (freshness === "durable-only") return "Durable local record only";
  return "Local facts only";
}

function networkAvailabilityLabel(
  availability: ActivityDetail["chain"]["availability"],
): string {
  if (availability === "disabled") return "Disabled";
  if (availability === "not-configured") return "Not configured";
  if (availability === "unavailable") return "Configuration unavailable";
  return networkStatusLabel("local");
}

function networkEvidenceCopy(
  availability: ActivityDetail["chain"]["availability"],
  freshness: ActivityDetail["freshness"],
  refreshedAtMs: number | null,
): string {
  if (availability === "disabled") {
    return "This network is disabled in Wren. No current network evidence is available.";
  }
  if (availability === "not-configured") {
    return "This network is not configured in Wren. No current network evidence is available.";
  }
  if (availability === "unavailable") {
    return "Wren could not read this network configuration. No current network evidence is shown.";
  }
  const observed =
    refreshedAtMs === null ? "" : ` Last checked ${timeLabel(refreshedAtMs)}.`;
  if (freshness === "fresh")
    return `Configured-network evidence may be incomplete.${observed}`;
  if (freshness === "stale")
    return `Configured-network evidence is stale. Showing the last observed result.${observed}`;
  if (freshness === "durable-only")
    return "No current configured-network observation is available. Showing the durable local record.";
  return "No configured-network observation is available. Showing local transaction facts only.";
}

function timeLabel(value: number): string {
  if (!Number.isSafeInteger(value) || value <= 0) return "Unavailable";
  try {
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) return "Unavailable";
    const formatted = date.toLocaleString();
    return formatted === "Invalid Date" ? "Unavailable" : formatted;
  } catch {
    return "Unavailable";
  }
}

function receiptBlockNumber(value: string): string {
  if (!/^0x(?:0|[1-9a-f][0-9a-f]*)$/u.test(value)) return "Unavailable";
  try {
    return BigInt(value).toString(10);
  } catch {
    return "Unavailable";
  }
}

function copyControlCopy(
  label: "From" | "To" | "Transaction hash",
): Readonly<{ action: string; copied: string; hint: string }> {
  if (label === "From") {
    return Object.freeze({
      action: "Copy sender address",
      copied: "Sender address copied",
      hint: "Copies the exact sender address",
    });
  }
  if (label === "To") {
    return Object.freeze({
      action: "Copy recipient address",
      copied: "Recipient address copied",
      hint: "Copies the exact recipient address",
    });
  }
  return Object.freeze({
    action: "Copy transaction hash",
    copied: "Transaction hash copied",
    hint: "Copies the exact transaction hash",
  });
}

function copyFeedbackMessage(
  label: "From" | "To" | "Transaction hash",
): string {
  return `${copyControlCopy(label).copied}.`;
}

const styles = StyleSheet.create({
  titleBlock: { gap: wrenSpace[2] },
  title: wrenTextStyles.title,
  subtitle: { ...wrenTextStyles.body, color: wrenColors.textTertiary },
  flow: { gap: wrenSpace[6] },
  outcomeHero: {
    backgroundColor: wrenColors.inset,
    borderColor: wrenColors.borderSubtle,
    borderLeftWidth: 2,
    gap: wrenSpace[2],
    padding: wrenSpace[4],
  },
  eyebrow: {
    ...wrenTextStyles.caption,
    color: wrenColors.gold,
    textTransform: "uppercase",
  },
  outcome: wrenTextStyles.heading,
  outcomeNote: { ...wrenTextStyles.small, color: wrenColors.textTertiary },
  section: { gap: wrenSpace[2] },
  sectionTitle: {
    ...wrenTextStyles.small,
    color: wrenColors.textSecondary,
    fontFamily: wrenFonts.uiMedium,
  },
  facts: {
    borderTopColor: wrenColors.borderSubtle,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  fact: {
    borderBottomColor: wrenColors.borderSubtle,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: wrenSpace[4],
    minHeight: 48,
    paddingVertical: wrenSpace[3],
  },
  factLabel: { ...wrenTextStyles.small, color: wrenColors.textMuted },
  factValue: {
    ...wrenTextStyles.small,
    color: wrenColors.textPrimary,
    flexShrink: 1,
  },
  mono: { fontFamily: wrenFonts.monoRegular, fontSize: 12, lineHeight: 18 },
  copyFact: { gap: wrenSpace[2] },
  evidenceNote: {
    ...wrenTextStyles.small,
    color: wrenColors.textTertiary,
    paddingTop: wrenSpace[2],
  },
  copyNotice: { ...wrenTextStyles.small, color: wrenColors.success },
  copyFailure: { ...wrenTextStyles.small, color: wrenColors.danger },
});
