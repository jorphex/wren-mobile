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
      <WrenLedgerSection title="Transfer">
        <WrenFactRow
          label="Amount"
          value={`${amountsHidden ? MASKED_BALANCE_VALUE : review.amount.decimal} ${review.chain.currency.symbol}`}
          valueRole="technical"
        />
        <WrenFactRow
          detail={recipientProvenance ?? "Manual address"}
          label="Send to"
          value={review.recipient.address}
          valueRole="technical"
        />
        <WrenFactRow
          detail={`${review.chain.currency.symbol} · ${review.chain.id}${review.chain.testnet ? " · Test network" : ""}`}
          label="Network"
          value={review.chain.name}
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
  const visibleRisks = preflight.risks.filter(
    (risk) => risk !== "local-contact-unverified",
  );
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
          message="Refreshing fee and network checks."
          title="Checking network"
          tone="pending"
        />
      ) : null}

      {visibleRisks.length ? (
        <WrenLedgerSection title="Review first">
          {visibleRisks.map((risk) => (
            <WrenFactRow
              emphasis="warning"
              key={risk}
              label="Risk"
              value={riskText(risk)}
            />
          ))}
        </WrenLedgerSection>
      ) : null}

      <WrenLedgerSection title="Transfer">
        <WrenFactRow label="Amount" value={value(preflight.amount.baseUnits)} />
        <WrenFactRow
          label="Maximum network fee"
          value={value(preflight.maximumFee)}
        />
        <WrenFactRow
          detail={recipientProvenance ?? "Manual address"}
          label="Send to"
          value={preflight.recipient.address}
          valueRole="technical"
        />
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
      </WrenLedgerSection>
    </>
  );
});

const styles = StyleSheet.create({
  title: wrenTextStyles.title,
});
