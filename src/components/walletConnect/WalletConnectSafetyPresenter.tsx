import { useState } from "react";
import { StyleSheet, View } from "react-native";

import {
  WALLETCONNECT_SAFE_REVIEW_SETTLEMENT_MESSAGE,
  type WalletConnectState,
} from "../../application/useWalletConnect";
import { wrenSpace } from "../../design/wren";
import { WrenButton } from "../WrenButton";
import { WrenFactRow, WrenLedgerSection } from "../WrenLedger";
import { WrenNotice } from "../WrenNotice";
import { WrenReviewOverlay } from "../WrenReviewOverlay";
import { useAppPrivacyCovered } from "../privacy/AppPrivacyCover";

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
  readonly onResolveChainSwitch: (approved: boolean) => void;
}>;

/** Provider-owned, route-independent bounded review evidence. */
export function WalletConnectSafetyPresenter({
  busy,
  state,
  onApproveSafeReview,
  onRejectSafeReview,
  onApproveGuardrailWarning,
  onRejectGuardrailWarning,
  onResolveChainSwitch,
}: WalletConnectSafetyPresenterProps) {
  const safe = state.safeMethodReview;
  const failedSafeReview =
    safe !== undefined &&
    state.message === WALLETCONNECT_SAFE_REVIEW_SETTLEMENT_MESSAGE;
  const warning = state.guardrailWarning;
  const chainSwitch = state.chainSwitch;
  const covered = useAppPrivacyCovered();
  return (
    <>
      <WrenReviewOverlay
        cancelLabel={failedSafeReview ? "Close" : "Decline"}
        confirmDisabled={safe === undefined || failedSafeReview}
        confirmLabel="Allow"
        consequence="Nothing changes if you decline."
        onCancel={() => {
          if (safe) void onRejectSafeReview(safe.reviewId);
        }}
        onConfirm={() => {
          if (safe) {
            void onApproveSafeReview(safe.reviewId, safe.fingerprint);
          }
        }}
        pending={busy}
        title={safe ? SAFE_TITLES[safe.kind] : "WalletConnect request"}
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
        confirmLabel="Continue anyway"
        consequence="You’ll still review and confirm the request before anything is signed."
        kind="destructive"
        onCancel={() => {
          if (warning) onRejectGuardrailWarning(warning.reviewId);
        }}
        onConfirm={() => {
          if (warning)
            onApproveGuardrailWarning(warning.reviewId, warning.fingerprint);
        }}
        pending={busy}
        title="Safety warning"
        visible={warning !== undefined}
      >
        {warning ? <GuardrailWarningFacts warning={warning} /> : null}
      </WrenReviewOverlay>
      <WrenReviewOverlay
        cancelLabel="Keep current network"
        confirmLabel="Switch network"
        consequence="This selects the network Wren uses for signing. Transaction approval happens in a separate review."
        onCancel={() => onResolveChainSwitch(false)}
        onConfirm={() => onResolveChainSwitch(true)}
        title={
          chainSwitch
            ? `Switch to ${chainSwitch.chainName}?`
            : "Switch network?"
        }
        visible={chainSwitch !== undefined && !covered && !safe && !warning}
      >
        {chainSwitch ? (
          <WrenLedgerSection title="Network switch">
            <WrenFactRow
              label="Connected app"
              value={chainSwitch.requester.label}
            />
            {chainSwitch.requester.url ? (
              <WrenFactRow
                label="Website"
                value={chainSwitch.requester.url}
                valueRole="technical"
              />
            ) : null}
            <WrenFactRow
              label="Chain"
              value={chainSwitch.chainId}
              valueRole="technical"
            />
          </WrenLedgerSection>
        ) : null}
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
  const [technicalVisible, setTechnicalVisible] = useState(false);
  return (
    <View style={styles.content}>
      {message ? (
        <WrenNotice
          message={message}
          title="Request not completed"
          tone="warning"
        />
      ) : null}
      <WrenLedgerSection title="Connection">
        <WrenFactRow
          label="Connected app"
          value={presentation.requester.label}
        />
        <WrenFactRow
          label="Website"
          value={presentation.requester.url ?? "Not provided"}
          valueRole="technical"
        />
        <WrenFactRow
          label="Account"
          value={presentation.account.address}
          valueRole="technical"
        />
        <WrenFactRow
          label="Network"
          value={presentation.chainId}
          valueRole="technical"
        />
      </WrenLedgerSection>
      <WrenLedgerSection title="Request">
        {"requiredMethods" in review.request ? (
          <WrenFactRow
            label="Methods"
            value={review.request.requiredMethods.join(", ") || "None"}
            valueRole="technical"
          />
        ) : "chainName" in review.request ? (
          <>
            <WrenFactRow label="Network" value={review.request.chainName} />
            <WrenFactRow
              label="Chain"
              value={review.request.chainId}
              valueRole="technical"
            />
            <WrenFactRow
              label="Currency"
              value={`${review.request.nativeCurrency.name} (${review.request.nativeCurrency.symbol})`}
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
              label="Token address"
              value={review.request.address}
              valueRole="technical"
            />
          </>
        )}
      </WrenLedgerSection>
      <WrenButton
        label={
          technicalVisible ? "Hide technical details" : "Show technical details"
        }
        onPress={() => setTechnicalVisible((visible) => !visible)}
        variant="secondary"
      />
      {technicalVisible ? (
        <WrenLedgerSection title="Technical details">
          {"chainName" in review.request ? (
            <>
              <WrenFactRow
                label="Status"
                value={
                  review.chainDisposition === "already-configured"
                    ? "Already configured"
                    : "Network RPC needs verification"
                }
              />
              <WrenFactRow
                label="Decimals"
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
                label="Explorer"
                value={review.request.blockExplorerUrls[0] ?? "Not set"}
                valueRole="technical"
              />
            </>
          ) : null}
          <WrenFactRow
            label="Fingerprint"
            value={review.fingerprint}
            valueRole="technical"
          />
        </WrenLedgerSection>
      ) : null}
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
      <WrenLedgerSection title="What triggered this warning">
        <WrenFactRow label="Connected app" value={warning.requester.label} />
        <WrenFactRow
          label="Website"
          value={warning.requester.url ?? "Not provided"}
          valueRole="technical"
        />
        <WrenFactRow
          label="Full address"
          value={warning.account.address}
          valueRole="technical"
        />
        <WrenFactRow
          label="Network"
          value={warning.chainId}
          valueRole="technical"
        />
        <WrenFactRow
          label="Issues"
          value={warning.review.violations.map(violationLabel).join(", ")}
        />
      </WrenLedgerSection>
      <WrenLedgerSection title="Request details">
        <AuthorityAddressFacts
          label="Contract"
          values={intent.targets}
          unverifiable={unverifiable.has("targets")}
        />
        <WrenFactRow
          label="Amount"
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
          label="Spender"
          values={intent.spenders}
          unverifiable={unverifiable.has("spenders")}
        />
      </WrenLedgerSection>
    </View>
  );
}

const SAFE_TITLES: Readonly<
  Record<"permission" | "add-chain" | "watch-asset", string>
> = {
  permission: "Review app access",
  "add-chain": "Review network addition",
  "watch-asset": "Review token addition",
};

const VIOLATION_LABELS: Readonly<
  Record<
    NonNullable<
      WalletConnectState["guardrailWarning"]
    >["review"]["violations"][number]["code"],
    string
  >
> = {
  expired: "Spending rule expired",
  "native-value-exceeded": "Amount exceeds your limit",
  "native-value-unverifiable": "Could not check the amount",
  "spender-not-allowed": "Spender is not allowed",
  "spenders-unverifiable": "Spender cannot be verified",
  "target-not-allowed": "Contract address is not allowed",
  "targets-unverifiable": "Could not verify destination address",
  "token-amount-exceeded": "Token amount exceeds your limit",
  "token-amounts-unverifiable": "Token amount cannot be verified",
  "token-not-allowed": "Token is not allowed",
};

function violationLabel(
  violation: NonNullable<
    WalletConnectState["guardrailWarning"]
  >["review"]["violations"][number],
) {
  return VIOLATION_LABELS[violation.code];
}
function AuthorityAddressFacts({
  label,
  values,
  unverifiable,
}: Readonly<{
  label: string;
  values: readonly string[];
  unverifiable: boolean;
}>) {
  if (unverifiable) {
    return <WrenFactRow label={`${label}s`} value="Cannot verify" />;
  }
  if (values.length === 0) {
    return <WrenFactRow label={`${label}s`} value="None" />;
  }
  return (
    <>
      {values.map((value, index) => (
        <WrenFactRow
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
