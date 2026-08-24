import { forwardRef } from "react";
import { StyleSheet, Text } from "react-native";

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
      return "No ETH will move. A network fee still applies.";
    case "testnet":
      return "This is a test network.";
    case "self-transfer":
      return "Sending to this account.";
    case "local-contact-unverified":
      return "The saved contact label is local and unverified.";
    case "recipient-contract":
      return "Recipient is a contract.";
    case "recipient-eip-7702-delegation":
      return "Recipient uses programmable code.";
  }
}

function riskSummary(
  risks: readonly NativeTransferPreflight["risks"][number][],
): string {
  const zeroValue = risks.includes("zero-value");
  const selfTransfer = risks.includes("self-transfer");
  const remaining = risks.filter(
    (risk) => risk !== "zero-value" && risk !== "self-transfer",
  );
  const messages = [
    ...(zeroValue && selfTransfer
      ? ["Self-transfer: no ETH will move; only the network fee is spent."]
      : zeroValue
        ? ["No ETH will move; only the network fee is spent."]
        : selfTransfer
          ? ["This sends ETH back to the same account."]
          : []),
    ...remaining.map(riskText),
  ];
  return messages.join(" ");
}

export const SendFinalCheck = forwardRef<
  Text,
  {
    readonly amountsHidden: boolean;
    readonly evidenceStale: boolean;
    readonly preflight: NativeTransferPreflight;
    readonly recipientProvenance: string | undefined;
    readonly signingAvailable: boolean;
  }
>(function SendFinalCheck(
  {
    amountsHidden,
    evidenceStale,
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
    (risk) =>
      risk !== "local-contact-unverified" &&
      risk !== "zero-value" &&
      risk !== "self-transfer",
  );
  return (
    <>
      <Text ref={headingRef} accessibilityRole="header" style={styles.title}>
        Review transfer
      </Text>
      {!signingAvailable ? (
        <WrenNotice
          message="Protected signing is unavailable on this device."
          title="Signing unavailable"
          tone="warning"
        />
      ) : evidenceStale ? (
        <WrenNotice
          message="Check the fee again before continuing."
          title="Fee expired"
          tone="danger"
        />
      ) : null}

      {visibleRisks.length ? (
        <WrenNotice
          message={riskSummary(visibleRisks)}
          title="Check"
          tone="warning"
        />
      ) : null}

      <WrenLedgerSection title="Transfer">
        <WrenFactRow label="Amount" value={value(preflight.amount.baseUnits)} />
        <WrenFactRow
          label="Maximum network fee"
          value={value(preflight.maximumFee)}
        />
        <WrenFactRow
          {...(recipientProvenance ? { detail: recipientProvenance } : {})}
          label="Send to"
          value={preflight.recipient.address}
          valueRole="technical"
        />
        <WrenFactRow
          detail={preflight.chain.currency.symbol}
          label="Network"
          value={preflight.chain.name}
        />
      </WrenLedgerSection>
    </>
  );
});

const styles = StyleSheet.create({
  title: wrenTextStyles.title,
});
