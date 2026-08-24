import { forwardRef } from "react";
import { StyleSheet, Text } from "react-native";

import type { NativeSendReview } from "../../domain/send";
import type { NativeTransferPreflight } from "../../domain/nativeTransferPreflight";
import { formatBaseUnits } from "../../domain/balance";
import { wrenTextStyles } from "../../design/wren";
import { MASKED_BALANCE_VALUE } from "../assets/useBalancePrivacyPresentation";
import { WrenFactRow, WrenLedgerSection } from "../WrenLedger";
import { WrenNotice } from "../WrenNotice";

function amountText(
  value: bigint,
  currency: Readonly<{ decimals: number; symbol: string }>,
): string {
  return `${formatBaseUnits(value, currency.decimals)} ${currency.symbol}`;
}

function dateText(value: number): string {
  return new Date(value).toLocaleString();
}

function riskText(risk: NativeTransferPreflight["risks"][number]): string {
  switch (risk) {
    case "zero-value":
      return "This transaction sends no native currency, but it can still spend a network fee.";
    case "testnet":
      return "Test network — these funds may not have real-world value.";
    case "self-transfer":
      return "The recipient is the sending account.";
    case "local-contact-unverified":
      return "The saved contact label is local and unverified.";
    case "recipient-contract":
      return "The recipient is a contract and may handle funds differently.";
    case "recipient-eip-7702-delegation":
      return "The recipient uses EIP-7702 delegation and behaves like programmable code.";
  }
}

export const SendDraftReview = forwardRef<
  Text,
  {
    readonly amountsHidden: boolean;
    readonly recipientProvenance: string | undefined;
    readonly review: NativeSendReview;
  }
>(function SendDraftReview(
  { amountsHidden, recipientProvenance, review },
  headingRef,
) {
  return (
    <>
      <Text ref={headingRef} accessibilityRole="header" style={styles.title}>
        Review transfer
      </Text>
      <WrenNotice
        message="Fees and live checks come next. Nothing is signed or sent here."
        title="Draft only"
      />
      {review.risks.includes("zero-value") ? (
        <WrenNotice
          message="This sends no native currency, but it can still spend a network fee."
          title="Network fee still applies"
          tone="warning"
        />
      ) : null}
      <WrenLedgerSection title="Transfer">
        <WrenFactRow
          detail={`${review.chain.currency.symbol} · ${review.chain.id}${review.chain.testnet ? " · Test network" : ""}`}
          label="Network"
          value={review.chain.name}
        />
        <WrenFactRow
          label="From"
          value={review.signer.address}
          valueRole="technical"
        />
        <WrenFactRow
          detail={recipientProvenance ?? "Manual address"}
          label="Send to"
          value={review.recipient.address}
          valueRole="technical"
        />
        <WrenFactRow
          detail={`Balance before fees: ${
            amountsHidden
              ? MASKED_BALANCE_VALUE
              : amountText(review.balance.baseUnits, review.chain.currency)
          }`}
          label="Amount"
          value={`${amountsHidden ? MASKED_BALANCE_VALUE : review.amount.decimal} ${review.chain.currency.symbol}`}
          valueRole="technical"
        />
      </WrenLedgerSection>
    </>
  );
});

export const SendFinalCheck = forwardRef<
  Text,
  {
    readonly amountsHidden: boolean;
    readonly evidenceStale: boolean;
    readonly loading: boolean;
    readonly preflight: NativeTransferPreflight;
    readonly recipientProvenance: string | undefined;
    readonly signingAvailable: boolean;
  }
>(function SendFinalCheck(
  {
    amountsHidden,
    evidenceStale,
    loading,
    preflight,
    recipientProvenance,
    signingAvailable,
  },
  headingRef,
) {
  const value = (amount: bigint) =>
    amountsHidden
      ? MASKED_BALANCE_VALUE
      : amountText(amount, preflight.chain.currency);
  return (
    <>
      <Text ref={headingRef} accessibilityRole="header" style={styles.title}>
        Fee and final check
      </Text>
      {!signingAvailable ? (
        <WrenNotice
          message="This build or device cannot open the native signing review."
          title="Signing unavailable"
          tone="warning"
        />
      ) : evidenceStale ? (
        <WrenNotice
          message="Fee, balance, or network evidence may have changed. Refresh before continuing."
          title="Final check expired"
          tone="danger"
        />
      ) : loading ? (
        <WrenNotice
          message="Refreshing fee, balance, nonce, and simulation evidence."
          title="Checking network"
          tone="pending"
        />
      ) : (
        <WrenNotice
          message="The native review will repeat the exact authority before approval."
          title="Ready for native review"
          tone="info"
        />
      )}

      {preflight.risks.length ? (
        <WrenLedgerSection title="Review first">
          {preflight.risks.map((risk) => (
            <WrenFactRow
              emphasis="warning"
              key={risk}
              label="Risk"
              value={riskText(risk)}
            />
          ))}
        </WrenLedgerSection>
      ) : null}

      <WrenLedgerSection title="Authority">
        <WrenFactRow
          detail={`${preflight.chain.currency.symbol} · ${preflight.chain.id}${preflight.chain.testnet ? " · Test network" : ""}`}
          label="Network"
          value={preflight.chain.name}
        />
        <WrenFactRow
          label="From"
          value={preflight.signer.address}
          valueRole="technical"
        />
        <WrenFactRow
          detail={recipientProvenance ?? "Manual address"}
          label="Send to"
          value={preflight.recipient.address}
          valueRole="technical"
        />
      </WrenLedgerSection>

      <WrenLedgerSection title="Cost">
        <WrenFactRow label="Amount" value={value(preflight.amount.baseUnits)} />
        <WrenFactRow
          label="Maximum network fee"
          value={value(preflight.maximumFee)}
        />
        <WrenFactRow
          label="Maximum total"
          value={value(preflight.maximumCost)}
        />
        <WrenFactRow
          label="Balance after maximum"
          value={value(preflight.remainingBalance)}
        />
      </WrenLedgerSection>

      <WrenLedgerSection title="Evidence">
        <WrenFactRow
          label="Nonce"
          value={preflight.evidence.nonces.anchored.toString()}
          valueRole="technical"
        />
        <WrenFactRow
          detail={`Checked ${dateText(preflight.evidence.evaluatedAtMs)}`}
          label="Valid until"
          value={dateText(preflight.evidence.expiresAtMs)}
        />
      </WrenLedgerSection>
    </>
  );
});

const styles = StyleSheet.create({
  title: wrenTextStyles.title,
});
