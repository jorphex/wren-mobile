import {
  useRef,
  useState,
  type ComponentRef,
  type ReactNode,
  type RefObject,
} from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import type {
  ActivityDetail,
  ActivityDetailSnapshot,
} from "../../application/activityDetail";
import type { Eip7702ClearanceViewState } from "../../application/useEip7702Clearance";
import type { TransactionReplacementProductView } from "../../application/transactionReplacementProductRuntime.native";
import { formatBaseUnits } from "../../domain/balance";
import { findReviewedTokenCatalogEntry } from "../../domain/reviewedTokenCatalog";
import { compactAddress } from "../../design/addressPresentation";
import {
  wrenColors,
  wrenFonts,
  wrenSpace,
  wrenTargets,
  wrenTextStyles,
} from "../../design/wren";
import { WrenButton } from "../WrenButton";
import { WrenActionShelf } from "../WrenActionShelf";
import { WrenIcon } from "../WrenIcon";
import { WrenFactRow, WrenLedgerSection } from "../WrenLedger";
import { WrenNotice } from "../WrenNotice";
import { MASKED_BALANCE_VALUE } from "../assets/useBalancePrivacyPresentation";
import { WrenScreen } from "../WrenScreen";
import { WrenStateView } from "../WrenStateView";
import { TransactionLifecycle } from "./TransactionLifecycle";

export function ActivityDetailScreen({
  copyFeedback,
  copyFailure,
  eip7702Clearance,
  onBack,
  onCheckStatus,
  onCopy,
  onRefresh,
  onCancelReplacement,
  onCheckReplacement,
  onDiscardReplacement,
  onRequestRetry,
  onRequestReplacementRetry,
  onSpeedUp,
  onSubmitSigned,
  recoveryAction,
  recoveryNotice,
  replacementAction,
  replacementNotice,
  replacementRetryReady = false,
  replacementView,
  retryReady = false,
  snapshot,
  tokenPresentation,
  titleRef,
  valuesHidden = true,
}: Readonly<{
  copyFeedback?: "From" | "To" | "Transaction hash" | undefined;
  copyFailure?: string | undefined;
  eip7702Clearance: Eip7702ClearanceViewState;
  onBack: () => void;
  onCheckStatus: () => void;
  onCopy: (value: string, label: "From" | "To" | "Transaction hash") => void;
  onRefresh: () => void;
  onCancelReplacement: () => void;
  onCheckReplacement: () => void;
  onDiscardReplacement: () => void;
  onRequestRetry: (launcher: unknown) => void;
  onRequestReplacementRetry: () => void;
  onSpeedUp: () => void;
  onSubmitSigned: () => void;
  recoveryAction?: "check" | "retry" | "submit" | undefined;
  recoveryNotice?:
    | Readonly<{ message: string; tone: "danger" | "success" | "warning" }>
    | undefined;
  replacementAction?:
    "speed-up" | "cancel" | "check" | "retry" | "discard" | undefined;
  replacementNotice?: string | undefined;
  replacementRetryReady?: boolean;
  replacementView?: TransactionReplacementProductView | undefined;
  retryReady?: boolean;
  snapshot: ActivityDetailSnapshot;
  tokenPresentation?: Readonly<{
    decimals: number;
    symbol: string;
    unverified?: boolean;
  }>;
  titleRef: RefObject<Text | null>;
  valuesHidden?: boolean;
}>) {
  const readyDetail =
    snapshot.phase === "ready" || snapshot.phase === "stale"
      ? snapshot.detail
      : null;
  return (
    <WrenScreen
      actionShelf={
        readyDetail ? (
          replacementView &&
          (replacementView.eligible || replacementView.activeAttempt) ? (
            <TransactionReplacementShelf
              action={replacementAction}
              detailStatus={readyDetail.status}
              onCancel={onCancelReplacement}
              onCheck={onCheckReplacement}
              onDiscard={onDiscardReplacement}
              onRequestRetry={onRequestReplacementRetry}
              onSpeedUp={onSpeedUp}
              retryReady={replacementRetryReady}
              view={replacementView}
            />
          ) : (
            <TransactionRecoveryShelf
              action={recoveryAction}
              kind={readyDetail.local.kind}
              onCheckStatus={onCheckStatus}
              onRequestRetry={onRequestRetry}
              onSubmitSigned={onSubmitSigned}
              retryReady={retryReady}
              status={readyDetail.status}
            />
          )
        ) : undefined
      }
      hero={<DetailTitle titleRef={titleRef} />}
      onBack={onBack}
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
            recoveryNotice={recoveryNotice}
            replacementNotice={replacementNotice}
            replacementView={replacementView}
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

function TransactionReplacementShelf({
  action,
  detailStatus,
  onCancel,
  onCheck,
  onDiscard,
  onRequestRetry,
  onSpeedUp,
  retryReady,
  view,
}: Readonly<{
  action?: "speed-up" | "cancel" | "check" | "retry" | "discard" | undefined;
  detailStatus: ActivityDetail["status"];
  onCancel: () => void;
  onCheck: () => void;
  onDiscard: () => void;
  onRequestRetry: () => void;
  onSpeedUp: () => void;
  retryReady: boolean;
  view: TransactionReplacementProductView;
}>) {
  const attempt = view.activeAttempt;
  if (attempt?.state === "signed-resolution-required") {
    return (
      <WrenActionShelf>
        <WrenButton
          busy={action === "discard"}
          busyLabel="Discarding…"
          disabled={action !== undefined}
          label="Discard unsubmitted replacement"
          onPress={onDiscard}
          variant="secondary"
        />
      </WrenActionShelf>
    );
  }
  if (
    view.authorityAvailable &&
    (attempt?.state === "submission-uncertain" ||
      attempt?.state === "submitted")
  ) {
    return (
      <WrenActionShelf>
        <WrenButton
          busy={action === "check"}
          busyLabel="Checking…"
          disabled={action !== undefined}
          label="Check replacement"
          onPress={onCheck}
        />
        {attempt.state === "submission-uncertain" && retryReady ? (
          <WrenButton
            busy={action === "retry"}
            busyLabel="Retrying…"
            disabled={action !== undefined}
            label="Retry exact replacement"
            onPress={onRequestRetry}
            variant="danger"
          />
        ) : null}
      </WrenActionShelf>
    );
  }
  if (!view.eligible || detailStatus !== "submitted") return null;
  return (
    <WrenActionShelf>
      <WrenButton
        busy={action === "speed-up"}
        busyLabel="Preparing…"
        disabled={action !== undefined}
        label="Speed up"
        onPress={onSpeedUp}
      />
      <WrenButton
        busy={action === "cancel"}
        busyLabel="Preparing…"
        disabled={action !== undefined}
        label="Try to cancel"
        onPress={onCancel}
        variant="danger"
      />
    </WrenActionShelf>
  );
}

function TransactionRecoveryShelf({
  action,
  kind,
  onCheckStatus,
  onRequestRetry,
  onSubmitSigned,
  retryReady,
  status,
}: Readonly<{
  action?: "check" | "retry" | "submit" | undefined;
  kind: ActivityDetail["local"]["kind"];
  onCheckStatus: () => void;
  onRequestRetry: (launcher: unknown) => void;
  onSubmitSigned: () => void;
  retryReady: boolean;
  status: ActivityDetail["status"];
}>) {
  const retryLauncherRef = useRef<ComponentRef<typeof Pressable>>(null);
  if (kind === "earn-workflow-step") return null;
  if (status === "signed") {
    return (
      <WrenActionShelf>
        <WrenButton
          busy={action === "submit"}
          busyLabel="Submitting…"
          disabled={action !== undefined}
          label="Submit transaction"
          onPress={onSubmitSigned}
        />
      </WrenActionShelf>
    );
  }
  if (status !== "uncertain") return null;
  return (
    <WrenActionShelf>
      <WrenButton
        busy={action === "check"}
        busyLabel="Checking…"
        disabled={action !== undefined}
        label={retryReady ? "Check again" : "Check status"}
        onPress={onCheckStatus}
        variant={retryReady ? "secondary" : "primary"}
      />
      {retryReady ? (
        <WrenButton
          busy={action === "retry"}
          busyLabel="Retrying…"
          disabled={action !== undefined}
          label="Retry same transaction"
          onPress={() => onRequestRetry(retryLauncherRef.current)}
          ref={retryLauncherRef}
          variant="danger"
        />
      ) : null}
    </WrenActionShelf>
  );
}

function DetailTitle({
  titleRef,
}: Readonly<{ titleRef: RefObject<Text | null> }>) {
  return (
    <Text accessibilityRole="header" ref={titleRef} style={styles.title}>
      Transaction details
    </Text>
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
  recoveryNotice,
  replacementNotice,
  replacementView,
  refreshedAtMs,
  tokenPresentation,
  valuesHidden,
}: Readonly<{
  copyFeedback?: "From" | "To" | "Transaction hash" | undefined;
  copyFailure?: string | undefined;
  detail: ActivityDetail;
  eip7702Clearance: Eip7702ClearanceViewState;
  onCopy: (value: string, label: "From" | "To" | "Transaction hash") => void;
  recoveryNotice?:
    | Readonly<{ message: string; tone: "danger" | "success" | "warning" }>
    | undefined;
  replacementNotice?: string | undefined;
  replacementView?: TransactionReplacementProductView | undefined;
  refreshedAtMs: number | null;
  tokenPresentation?: Readonly<{
    decimals: number;
    symbol: string;
    unverified?: boolean;
  }>;
  valuesHidden: boolean;
}>) {
  const [technicalVisible, setTechnicalVisible] = useState(false);
  const local = detail.local;
  const recipient = local.erc20?.recipient ?? local.to;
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
      <TransactionLifecycle
        chainName={detail.chain.name}
        confirmations={detail.receipt?.confirmations ?? null}
        replacement={replacementView?.attempts.at(-1)}
        status={detail.status}
      />

      {recoveryNotice ? (
        <WrenNotice
          message={recoveryNotice.message}
          title={
            recoveryNotice.tone === "danger"
              ? "Could not update"
              : recoveryNotice.tone === "success"
                ? "Transaction updated"
                : "Check before retrying"
          }
          tone={recoveryNotice.tone}
        />
      ) : null}

      {replacementNotice ? (
        <WrenNotice
          message={replacementNotice}
          title="Replacement"
          tone="info"
        />
      ) : null}

      {replacementView?.lineage ? (
        <ReplacementLineage view={replacementView} />
      ) : null}

      <DetailSection title="Transaction">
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
          </>
        ) : null}
        {local.transactionHash ? (
          <CopyFact
            copied={copyFeedback === "Transaction hash"}
            label="Transaction hash"
            onCopy={onCopy}
            value={local.transactionHash}
          />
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
            </>
          ) : (
            <WrenNotice
              message={
                eip7702Clearance.phase === "loading"
                  ? "Checking receipt and account code at the same canonical block…"
                  : "No current canonical empty-code proof is shown."
              }
              title={
                eip7702Clearance.phase === "loading"
                  ? "Checking clearance evidence"
                  : "Clearance unverified"
              }
              tone={
                eip7702Clearance.phase === "loading" ? "pending" : "uncertain"
              }
            />
          )}
        </DetailSection>
      ) : null}

      {detail.chain.availability !== "enabled" ||
      detail.freshness !== "fresh" ? (
        <WrenNotice
          message={networkEvidenceCopy(
            detail.chain.availability,
            detail.freshness,
            refreshedAtMs,
          )}
          title="Network evidence"
          tone="uncertain"
        />
      ) : null}

      <WrenButton
        accessibilityHint="Shows or hides raw transaction fields"
        label={
          technicalVisible ? "Hide technical details" : "Show technical details"
        }
        onPress={() => setTechnicalVisible((current) => !current)}
        variant="secondary"
      />
      {technicalVisible ? (
        <DetailSection title="Technical details">
          <Fact label="Profile" value={local.profile} />
          <Fact label="Network" value={detail.chain.name} />
          <Fact label="Chain" value={local.chainId} />
          <Fact
            label="Network status"
            value={
              detail.chain.availability === "enabled"
                ? networkStatusLabel(detail.freshness)
                : networkAvailabilityLabel(detail.chain.availability)
            }
          />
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
          <Fact
            label="Calldata bytes"
            value={String(local.calldataByteCount)}
          />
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
            <Fact
              label="Calldata selector"
              mono
              value={local.calldataSelector}
            />
          ) : null}
          {detail.chain.availability === "enabled" && detail.receipt ? (
            <>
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
              <Text style={styles.caution}>
                Confirmations are not finality.
              </Text>
            </>
          ) : null}
          <Fact label="Created" value={timeLabel(local.createdAt)} />
          <Fact label="Last updated" value={timeLabel(local.updatedAt)} />
        </DetailSection>
      ) : null}

      {copyFailure ? (
        <WrenNotice
          message={copyFailure}
          title="Could not copy"
          tone="danger"
        />
      ) : null}
    </View>
  );
}

function ReplacementLineage({
  view,
}: Readonly<{ view: TransactionReplacementProductView }>) {
  const latest = view.attempts.at(-1);
  if (!latest) return null;
  return (
    <DetailSection title="Replacement">
      <Fact
        label="Attempt"
        value={latest.replacementKind === "cancel" ? "Cancel" : "Speed up"}
      />
      <Fact label="Status" value={replacementStateLabel(latest.state)} />
      {latest.hash ? (
        <Fact label="Replacement hash" mono value={latest.hash} />
      ) : null}
    </DetailSection>
  );
}

function replacementStateLabel(
  state: TransactionReplacementProductView["attempts"][number]["state"],
): string {
  if (state === "reviewing") return "Reviewing";
  if (state === "interrupted") return "Not signed";
  if (state === "signed") return "Signed locally";
  if (state === "signed-resolution-required") return "Signed, not submitted";
  if (state === "submitting") return "Submitting";
  if (state === "submission-uncertain") return "Submission uncertain";
  if (state === "submitted") return "Submitted";
  if (state === "confirmed") return "Replacement confirmed";
  return "Original confirmed first";
}

function DetailSection({
  children,
  title,
}: Readonly<{ children: ReactNode; title: string }>) {
  return <WrenLedgerSection title={title}>{children}</WrenLedgerSection>;
}

function Fact({
  label,
  mono = false,
  value,
}: Readonly<{ label: string; mono?: boolean; value: string }>) {
  return (
    <WrenFactRow
      label={label}
      value={value}
      valueRole={mono ? "technical" : "text"}
    />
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
  const copy = copyControlCopy(label);
  const visibleValue =
    label === "Transaction hash"
      ? compactTransactionHash(value)
      : compactAddress(value);
  return (
    <WrenFactRow
      label={label}
      value={
        <Pressable
          accessibilityHint={copy.hint}
          accessibilityLabel={copied ? copy.copied : copy.action}
          accessibilityRole="button"
          onPress={() => onCopy(value, label)}
          style={({ pressed }) => [
            styles.copyValue,
            pressed && styles.copyValuePressed,
          ]}
        >
          <Text numberOfLines={1} style={styles.copyValueText}>
            {visibleValue}
          </Text>
          <WrenIcon
            color={copied ? wrenColors.success : wrenColors.textSecondary}
            name={copied ? "check" : "copy"}
            size={18}
          />
        </Pressable>
      }
    />
  );
}

function compactTransactionHash(value: string): string {
  if (value.length <= 18) return value;
  return `${value.slice(0, 10)}…${value.slice(-8)}`;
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
    return "Turn on this network to check live status.";
  }
  if (availability === "not-configured") {
    return "Add this network to check live status.";
  }
  if (availability === "unavailable") {
    return "Live status could not be checked.";
  }
  const observed =
    refreshedAtMs === null ? "" : ` Last checked ${timeLabel(refreshedAtMs)}.`;
  if (freshness === "fresh") return `Live status may be incomplete.${observed}`;
  if (freshness === "stale")
    return `Live status may be out of date.${observed}`;
  if (freshness === "durable-only") return "Live status has not been checked.";
  return "Live status is unavailable.";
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
      action: "Copy from",
      copied: "Sender address copied",
      hint: "Copies the exact sender address",
    });
  }
  if (label === "To") {
    return Object.freeze({
      action: "Copy to",
      copied: "Recipient address copied",
      hint: "Copies the exact recipient address",
    });
  }
  return Object.freeze({
    action: "Copy hash",
    copied: "Transaction hash copied",
    hint: "Copies the exact transaction hash",
  });
}

const styles = StyleSheet.create({
  title: wrenTextStyles.title,
  flow: { gap: wrenSpace[4] },
  copyValue: {
    alignItems: "center",
    flexDirection: "row",
    gap: wrenSpace[2],
    justifyContent: "flex-end",
    minHeight: wrenTargets.action,
    minWidth: wrenTargets.action,
  },
  copyValuePressed: { opacity: 0.72 },
  copyValueText: {
    ...wrenTextStyles.body,
    color: wrenColors.textPrimary,
    fontFamily: wrenFonts.monoRegular,
  },
  caution: {
    ...wrenTextStyles.small,
    color: wrenColors.warning,
    padding: wrenSpace[3],
  },
});
