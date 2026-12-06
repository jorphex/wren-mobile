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
import { activityAssetChangePresentation } from "./activityAssetPresentation";
import { TransactionLifecycle } from "./TransactionLifecycle";

export function ActivityDetailScreen({
  actionFailure,
  copyFeedback,
  copyFailure,
  eip7702Clearance,
  onBack,
  onCheckStatus,
  onCopy,
  onOpenCounterpartyContact,
  onOpenExplorer,
  onRefresh,
  onCancelReplacement,
  onCheckReplacement,
  onDiscardReplacement,
  onRequestRetry,
  onRequestReplacementRetry,
  onSpeedUp,
  onSaveCounterparty,
  onSubmitSigned,
  recoveryAction,
  recoveryNotice,
  replacementAction,
  replacementPhase,
  replacementNotice,
  replacementRetryReady = false,
  replacementView,
  retryReady = false,
  snapshot,
  tokenPresentation,
  titleRef,
  valuesHidden = true,
}: Readonly<{
  actionFailure?: string | undefined;
  copyFeedback?: "From" | "To" | "Transaction hash" | undefined;
  copyFailure?: string | undefined;
  eip7702Clearance: Eip7702ClearanceViewState;
  onBack: () => void;
  onCheckStatus: () => void;
  onCopy: (value: string, label: "From" | "To" | "Transaction hash") => void;
  onOpenCounterpartyContact?: (() => void) | undefined;
  onOpenExplorer?: (() => void) | undefined;
  onRefresh: () => void;
  onCancelReplacement: () => void;
  onCheckReplacement: () => void;
  onDiscardReplacement: () => void;
  onRequestRetry: (launcher: unknown) => void;
  onRequestReplacementRetry: () => void;
  onSpeedUp: () => void;
  onSaveCounterparty?: (() => void) | undefined;
  onSubmitSigned: () => void;
  recoveryAction?: "check" | "retry" | "submit" | undefined;
  recoveryNotice?:
    | Readonly<{ message: string; tone: "danger" | "success" | "warning" }>
    | undefined;
  replacementAction?:
    "speed-up" | "cancel" | "check" | "retry" | "discard" | undefined;
  replacementPhase?: "preparing" | "submitting" | undefined;
  replacementNotice?:
    | Readonly<{
        message: string;
        tone: "danger" | "info" | "success" | "warning";
      }>
    | undefined;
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
        readyDetail && readyDetail.status !== "submitting" ? (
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
              phase={replacementPhase}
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
      onBack={onBack}
      title="Transaction details"
      titleRef={titleRef}
    >
      {snapshot.phase === "loading" ? <LoadingState /> : null}
      {snapshot.phase === "private" ? <PrivateState /> : null}
      {snapshot.phase === "missing" ? <MissingState onBack={onBack} /> : null}
      {snapshot.phase === "error" ? <ErrorState onRefresh={onRefresh} /> : null}
      {snapshot.phase === "ready" || snapshot.phase === "stale" ? (
        snapshot.detail ? (
          <DetailContent
            actionFailure={actionFailure}
            copyFeedback={copyFeedback}
            copyFailure={copyFailure}
            detail={snapshot.detail}
            eip7702Clearance={eip7702Clearance}
            onCopy={onCopy}
            onOpenCounterpartyContact={onOpenCounterpartyContact}
            onOpenExplorer={onOpenExplorer}
            onSaveCounterparty={onSaveCounterparty}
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
  phase,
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
  phase?: "preparing" | "submitting" | undefined;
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
  if (
    !view.eligible ||
    detailStatus !== "submitted" ||
    view.attempts.at(-1)?.state === "confirmed"
  )
    return null;
  return (
    <WrenActionShelf>
      <WrenButton
        busy={action === "speed-up"}
        busyLabel={phase === "submitting" ? "Submitting…" : "Preparing…"}
        disabled={action !== undefined}
        label="Speed up"
        onPress={onSpeedUp}
      />
      <WrenButton
        busy={action === "cancel"}
        busyLabel={phase === "submitting" ? "Submitting…" : "Preparing…"}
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
  actionFailure,
  copyFeedback,
  copyFailure,
  detail,
  eip7702Clearance,
  onCopy,
  onOpenCounterpartyContact,
  onOpenExplorer,
  onSaveCounterparty,
  recoveryNotice,
  replacementNotice,
  replacementView,
  refreshedAtMs,
  tokenPresentation,
  valuesHidden,
}: Readonly<{
  actionFailure?: string | undefined;
  copyFeedback?: "From" | "To" | "Transaction hash" | undefined;
  copyFailure?: string | undefined;
  detail: ActivityDetail;
  eip7702Clearance: Eip7702ClearanceViewState;
  onCopy: (value: string, label: "From" | "To" | "Transaction hash") => void;
  onOpenCounterpartyContact?: (() => void) | undefined;
  onOpenExplorer?: (() => void) | undefined;
  onSaveCounterparty?: (() => void) | undefined;
  recoveryNotice?:
    | Readonly<{ message: string; tone: "danger" | "success" | "warning" }>
    | undefined;
  replacementNotice?:
    | Readonly<{
        message: string;
        tone: "danger" | "info" | "success" | "warning";
      }>
    | undefined;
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
  const latestReplacement = replacementView?.attempts.at(-1);
  const replacement =
    latestReplacement?.state === "confirmed" &&
    detail.freshness === "fresh" &&
    detail.receipt
      ? undefined
      : latestReplacement;
  const changes = activityAssetChangePresentation(
    detail,
    tokenPresentation,
    valuesHidden ? MASKED_BALANCE_VALUE : undefined,
    replacement,
  );
  const counterpartyAction = onOpenCounterpartyContact ?? onSaveCounterparty;

  return (
    <View style={styles.flow}>
      <TransactionLifecycle
        chainName={detail.chain.name}
        confirmations={detail.receipt?.confirmations ?? null}
        replacement={replacement}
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
          message={replacementNotice.message}
          title="Replacement"
          tone={replacementNotice.tone}
        />
      ) : null}

      {replacementView?.lineage ? (
        <ReplacementLineage view={replacementView} />
      ) : null}

      <WrenLedgerSection
        emphasized={changes.rows.length > 0}
        title={changes.title}
      >
        {changes.rows.map(({ key, ...row }) => (
          <WrenFactRow
            key={key}
            {...row}
            centerVertically
            valueRole="technical"
          />
        ))}
        {changes.note ? (
          <Text style={styles.assetChangeNote}>{changes.note}</Text>
        ) : null}
      </WrenLedgerSection>

      <DetailSection title="Transaction">
        <Fact label="Type" value={detail.action ?? KIND_LABELS[local.kind]} />
        <CopyFact
          copied={copyFeedback === "From"}
          label="From"
          onCopy={onCopy}
          value={local.from}
        />
        {local.kind === "contract-deployment" ? (
          <Fact label="Expected address" value={recipient} mono />
        ) : (
          <CopyFact
            copied={copyFeedback === "To"}
            label="To"
            onCopy={onCopy}
            value={recipient}
          />
        )}
        {changes.callValueBaseUnits !== undefined ? (
          <Fact
            label="Call value"
            mono
            value={nativeValueLabel(
              detail.chain.nativeCurrency,
              changes.callValueBaseUnits,
              valuesHidden,
            )}
          />
        ) : null}
        <Fact
          label="Execution fee limit"
          mono
          value={nativeValueLabel(
            detail.chain.nativeCurrency,
            local.maxFeeReserveBaseUnits,
            valuesHidden,
          )}
        />
        {local.transactionHash ? (
          <CopyFact
            copied={copyFeedback === "Transaction hash"}
            label="Transaction hash"
            onCopy={onCopy}
            value={local.transactionHash}
          />
        ) : null}
      </DetailSection>

      {counterpartyAction || onOpenExplorer ? (
        <View style={styles.detailActions}>
          {counterpartyAction ? (
            <WrenButton
              accessibilityHint={
                onOpenCounterpartyContact
                  ? "Opens the saved contact for this transfer recipient"
                  : "Prefills this transfer recipient in a new local contact"
              }
              label={
                onOpenCounterpartyContact ? "View contact" : "Save recipient"
              }
              onPress={counterpartyAction}
              style={styles.detailAction}
              variant="secondary"
            />
          ) : null}
          {onOpenExplorer ? (
            <WrenButton
              accessibilityHint="Leaves Wren to open this exact transaction"
              label="View on explorer"
              onPress={onOpenExplorer}
              style={styles.detailAction}
              variant="secondary"
            />
          ) : null}
        </View>
      ) : null}

      {actionFailure ? (
        <WrenNotice
          message={actionFailure}
          title="Action unavailable"
          tone="danger"
        />
      ) : null}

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
                ? FRESHNESS_LABELS[detail.freshness]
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
      <Fact label="Status" value={REPLACEMENT_STATE_LABELS[latest.state]} />
      {latest.hash ? (
        <Fact label="Replacement hash" mono value={latest.hash} />
      ) : null}
    </DetailSection>
  );
}

const REPLACEMENT_STATE_LABELS: Readonly<
  Record<TransactionReplacementProductView["attempts"][number]["state"], string>
> = {
  reviewing: "Reviewing",
  interrupted: "Not signed",
  signed: "Signed locally",
  "signed-resolution-required": "Signed, not submitted",
  submitting: "Submitting",
  "submission-uncertain": "Submission uncertain",
  submitted: "Submitted",
  confirmed: "Replacement confirmed",
  "original-confirmed": "Original confirmed first",
};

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
      centerVertically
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
  const copy = COPY_CONTROL_COPY[label];
  const visibleValue =
    label === "Transaction hash"
      ? compactTransactionHash(value)
      : compactAddress(value);
  return (
    <WrenFactRow
      centerVertically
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
): string {
  if (hidden) return MASKED_BALANCE_VALUE;
  return currency
    ? `${formatBaseUnits(value, currency.decimals)} ${currency.symbol}`
    : `${value} native base units`;
}

const KIND_LABELS: Readonly<Record<ActivityDetail["local"]["kind"], string>> = {
  "native-transfer": "Native transfer",
  "erc20-transfer": "Token transfer",
  "eip7702-revocation": "Delegation removal",
  "earn-workflow-step": "Earn step",
  "contract-deployment": "Contract deployment",
  "contract-call": "Contract call",
};

const FRESHNESS_LABELS: Readonly<Record<ActivityDetail["freshness"], string>> =
  {
    fresh: "Fresh observation",
    stale: "Stale observation",
    "durable-only": "Durable local record only",
    local: "Local facts only",
  };

const AVAILABILITY_LABELS: Readonly<
  Partial<Record<ActivityDetail["chain"]["availability"], string>>
> = {
  disabled: "Disabled",
  "not-configured": "Not configured",
  unavailable: "Configuration unavailable",
};

function networkAvailabilityLabel(
  availability: ActivityDetail["chain"]["availability"],
): string {
  return AVAILABILITY_LABELS[availability] ?? FRESHNESS_LABELS.local;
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

const COPY_CONTROL_COPY: Readonly<
  Record<
    "From" | "To" | "Transaction hash",
    Readonly<{ action: string; copied: string; hint: string }>
  >
> = Object.freeze({
  From: Object.freeze({
    action: "Copy from",
    copied: "Sender address copied",
    hint: "Copies the exact sender address",
  }),
  To: Object.freeze({
    action: "Copy to",
    copied: "Recipient address copied",
    hint: "Copies the exact recipient address",
  }),
  "Transaction hash": Object.freeze({
    action: "Copy hash",
    copied: "Transaction hash copied",
    hint: "Copies the exact transaction hash",
  }),
});

const styles = StyleSheet.create({
  flow: { gap: wrenSpace[4] },
  assetChangeNote: {
    ...wrenTextStyles.small,
    color: wrenColors.textSecondary,
    padding: wrenSpace[3],
  },
  detailActions: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: wrenSpace[3],
  },
  detailAction: { flexBasis: 132, flexGrow: 1 },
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
