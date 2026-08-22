import { StyleSheet, View } from "react-native";

import {
  WALLETCONNECT_SAFE_REVIEW_SETTLEMENT_MESSAGE,
  type WalletConnectState,
} from "../../application/useWalletConnect";
import { wrenSpace } from "../../design/wren";
import { WrenFactRow, WrenLedgerSection } from "../WrenLedger";
import { WrenNotice } from "../WrenNotice";
import { WrenReviewOverlay } from "../WrenReviewOverlay";

export type WalletConnectSafetyPresenterProps = Readonly<{
  readonly busy: boolean;
  readonly state: WalletConnectState;
  readonly onApproveSafeReview: (
    reviewId: string,
    fingerprint: string,
  ) => Promise<unknown>;
  readonly onRejectSafeReview: (reviewId: string) => Promise<unknown>;
  readonly onApproveGuardrailWarning: (
    reviewId: string,
    fingerprint: string,
  ) => boolean;
  readonly onRejectGuardrailWarning: (reviewId: string) => boolean;
}>;

/** Provider-owned, route-independent bounded review evidence. */
export function WalletConnectSafetyPresenter({
  busy,
  state,
  onApproveSafeReview,
  onRejectSafeReview,
  onApproveGuardrailWarning,
  onRejectGuardrailWarning,
}: WalletConnectSafetyPresenterProps) {
  const safe = state.safeMethodReview;
  const failedSafeReview =
    safe !== undefined &&
    state.message === WALLETCONNECT_SAFE_REVIEW_SETTLEMENT_MESSAGE;
  const warning = state.guardrailWarning;
  return (
    <>
      <WrenReviewOverlay
        cancelLabel={failedSafeReview ? "Close" : "Decline"}
        confirmDisabled={safe === undefined || failedSafeReview}
        confirmLabel="Allow"
        consequence="This change is saved only after you allow this exact review."
        onCancel={() => {
          if (safe) void onRejectSafeReview(safe.reviewId);
        }}
        onConfirm={() => {
          if (safe) {
            void onApproveSafeReview(safe.reviewId, safe.fingerprint);
          }
        }}
        pending={busy}
        title={safe ? safeTitle(safe.kind) : "WalletConnect request"}
        visible={safe !== undefined}
      >
        {safe ? (
          <SafeMethodFacts
            message={failedSafeReview ? state.message : undefined}
            presentation={safe}
          />
        ) : null}
      </WrenReviewOverlay>
      <WrenReviewOverlay
        cancelLabel="Decline"
        confirmLabel="Acknowledge warning"
        consequence="Wren will recheck this exact warning before it continues."
        kind="destructive"
        onCancel={() => {
          if (warning) onRejectGuardrailWarning(warning.reviewId);
        }}
        onConfirm={() => {
          if (warning)
            onApproveGuardrailWarning(warning.reviewId, warning.fingerprint);
        }}
        pending={busy}
        title="Review safety warning"
        visible={warning !== undefined}
      >
        {warning ? <GuardrailWarningFacts warning={warning} /> : null}
      </WrenReviewOverlay>
    </>
  );
}

function SafeMethodFacts({
  message,
  presentation,
}: Readonly<{
  message: string | undefined;
  presentation: NonNullable<WalletConnectState["safeMethodReview"]>;
}>) {
  const { review } = presentation;
  return (
    <View style={styles.content}>
      {message ? (
        <WrenNotice
          message={message}
          title="Request not completed"
          tone="warning"
        />
      ) : null}
      <WrenNotice
        message={
          "chainName" in review.request
            ? "Wren checks each suggested network URL before saving. It saves only the listed explorer URL."
            : safeDescription(review.kind)
        }
        title={
          "chainName" in review.request
            ? "Check network details"
            : "Connected-app request"
        }
        tone="warning"
      />
      <WrenLedgerSection title="Review authority">
        <WrenFactRow
          label="Connected app"
          value={presentation.requester.label}
        />
        <WrenFactRow
          label="Origin"
          value={presentation.requester.url ?? "Not reported"}
          valueRole="technical"
        />
        <WrenFactRow label="Account" value="Selected account" />
        <WrenFactRow
          label="Full address"
          value={presentation.account.address}
          valueRole="technical"
        />
        <WrenFactRow
          divided={false}
          label="Session network"
          value={presentation.chainId}
          valueRole="technical"
        />
      </WrenLedgerSection>
      <WrenLedgerSection title="Request details">
        {"requiredMethods" in review.request ? (
          <>
            <WrenFactRow label="Scope" value="This account only" />
            <WrenFactRow
              divided={false}
              label="Requested methods"
              value={review.request.requiredMethods.join(", ") || "None"}
              valueRole="technical"
            />
          </>
        ) : "chainName" in review.request ? (
          <>
            <WrenFactRow label="Network" value={review.request.chainName} />
            <WrenFactRow
              label="Chain"
              value={review.request.chainId}
              valueRole="technical"
            />
            <WrenFactRow
              divided={false}
              label="Network status"
              value={
                review.chainDisposition === "already-configured"
                  ? "Already configured"
                  : "Endpoint verification required"
              }
            />
            <WrenFactRow
              label="Native currency"
              value={review.request.nativeCurrency.name}
            />
            <WrenFactRow
              label="Currency symbol"
              value={review.request.nativeCurrency.symbol}
              valueRole="technical"
            />
            <WrenFactRow
              label="Currency decimals"
              value={String(review.request.nativeCurrency.decimals)}
              valueRole="technical"
            />
            {review.request.rpcUrls.map((url, index) => (
              <WrenFactRow
                key={url}
                label={`RPC URL ${index + 1}`}
                value={url}
                valueRole="technical"
              />
            ))}
            <WrenFactRow
              divided={false}
              label="Explorer saved"
              value={review.request.blockExplorerUrls[0] ?? "Not set"}
              valueRole="technical"
            />
          </>
        ) : (
          <>
            <WrenFactRow
              label="Network"
              value={review.request.chainId ?? "Session network"}
              valueRole="technical"
            />
            <WrenFactRow
              divided={false}
              label="Token address"
              value={review.request.address}
              valueRole="technical"
            />
          </>
        )}
      </WrenLedgerSection>
      <WrenLedgerSection title="Review proof">
        <WrenFactRow
          divided={false}
          label="Fingerprint"
          value={review.fingerprint}
          valueRole="technical"
        />
      </WrenLedgerSection>
    </View>
  );
}

function GuardrailWarningFacts({
  warning,
}: Readonly<{ warning: NonNullable<WalletConnectState["guardrailWarning"]> }>) {
  const intent = warning.review.intent;
  const unverifiable = new Set(intent.unverifiable);
  return (
    <View style={styles.content}>
      <WrenNotice
        message="This request is outside this session’s safety limits or cannot be checked."
        title="Policy warning"
        tone="warning"
      />
      <WrenLedgerSection title="Why Wren is warning">
        <WrenFactRow label="Connected app" value={warning.requester.label} />
        <WrenFactRow
          label="Origin"
          value={warning.requester.url ?? "Not reported"}
          valueRole="technical"
        />
        <WrenFactRow
          label="Full address"
          value={warning.account.address}
          valueRole="technical"
        />
        <WrenFactRow
          label="Session network"
          value={warning.chainId}
          valueRole="technical"
        />
        <WrenFactRow label="Phase" value={warningPhaseLabel(warning.phase)} />
        <WrenFactRow
          divided={false}
          label="Findings"
          value={warning.review.violations.map(violationLabel).join(", ")}
        />
      </WrenLedgerSection>
      <WrenLedgerSection title="Request details">
        <AuthorityAddressFacts
          label="Target"
          values={intent.targets}
          unverifiable={unverifiable.has("targets")}
        />
        <WrenFactRow
          label="Native value"
          value={
            unverifiable.has("native-value")
              ? "Cannot verify"
              : intent.nativeValue
          }
          valueRole="technical"
        />
        <TokenAmountFacts
          values={intent.tokenAmounts}
          unverifiable={unverifiable.has("token-amounts")}
        />
        <AuthorityAddressFacts
          divided={false}
          label="Spender"
          values={intent.spenders}
          unverifiable={unverifiable.has("spenders")}
        />
      </WrenLedgerSection>
      <WrenLedgerSection title="Review proof">
        <WrenFactRow
          divided={false}
          label="Fingerprint"
          value={warning.fingerprint}
          valueRole="technical"
        />
      </WrenLedgerSection>
    </View>
  );
}

function safeTitle(kind: "permission" | "add-chain" | "watch-asset") {
  return kind === "permission"
    ? "Review connected-app access"
    : kind === "add-chain"
      ? "Review network addition"
      : "Review token addition";
}
function safeDescription(kind: "permission" | "add-chain" | "watch-asset") {
  return kind === "permission"
    ? "Allow only the methods this app requested for this session."
    : kind === "add-chain"
      ? "Wren verifies a new network endpoint before saving it."
      : "Wren reads token metadata from your configured network.";
}
function warningPhaseLabel(
  phase: NonNullable<WalletConnectState["guardrailWarning"]>["phase"],
) {
  return phase === "request-time"
    ? "Before review"
    : phase === "queued-change"
      ? "After queued changes"
      : "Before native signing";
}
function violationLabel(
  violation: NonNullable<
    WalletConnectState["guardrailWarning"]
  >["review"]["violations"][number],
) {
  const labels: Record<typeof violation.code, string> = {
    expired: "Policy expired",
    "native-value-exceeded": "Native value exceeds policy",
    "native-value-unverifiable": "Native value cannot be verified",
    "spender-not-allowed": "Spender is not allowed",
    "spenders-unverifiable": "Spender cannot be verified",
    "target-not-allowed": "Target is not allowed",
    "targets-unverifiable": "Target cannot be verified",
    "token-amount-exceeded": "Token amount exceeds policy",
    "token-amounts-unverifiable": "Token amount cannot be verified",
    "token-not-allowed": "Token is not allowed",
  };
  return labels[violation.code];
}
function AuthorityAddressFacts({
  divided = true,
  label,
  values,
  unverifiable,
}: Readonly<{
  divided?: boolean;
  label: string;
  values: readonly string[];
  unverifiable: boolean;
}>) {
  if (unverifiable) {
    return (
      <WrenFactRow
        divided={divided}
        label={`${label}s`}
        value="Cannot verify"
      />
    );
  }
  if (values.length === 0) {
    return <WrenFactRow divided={divided} label={`${label}s`} value="None" />;
  }
  return (
    <>
      {values.map((value, index) => (
        <WrenFactRow
          divided={divided || index < values.length - 1}
          key={value}
          label={values.length === 1 ? label : `${label} ${index + 1}`}
          value={value}
          valueRole="technical"
        />
      ))}
    </>
  );
}

function TokenAmountFacts({
  values,
  unverifiable,
}: Readonly<{
  values: readonly Readonly<{ token: string; amount: string }>[];
  unverifiable: boolean;
}>) {
  if (unverifiable)
    return <WrenFactRow label="Token amounts" value="Cannot verify" />;
  if (values.length === 0)
    return <WrenFactRow label="Token amounts" value="None" />;
  return (
    <>
      {values.map((value, index) => (
        <WrenFactRow
          divided={index < values.length - 1}
          key={`${value.token}:${value.amount}`}
          label={
            values.length === 1 ? "Token amount" : `Token amount ${index + 1}`
          }
          value={`${value.token} · ${value.amount}`}
          valueRole="technical"
        />
      ))}
    </>
  );
}

const styles = StyleSheet.create({ content: { gap: wrenSpace[4] } });
