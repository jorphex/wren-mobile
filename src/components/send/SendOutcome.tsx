import * as Clipboard from "expo-clipboard";
import { forwardRef } from "react";
import { AccessibilityInfo, StyleSheet, Text } from "react-native";

import type { TransactionOperation } from "../../adapters/sqlite/transactionOperations";
import { wrenTextStyles } from "../../design/wren";
import { WrenButton } from "../WrenButton";
import { WrenFactRow, WrenLedgerSection } from "../WrenLedger";
import { WrenNotice } from "../WrenNotice";

export interface SendOutcomeState {
  readonly outcome: "submitted" | "uncertain" | "signed-not-submitted";
  readonly operation: TransactionOperation;
}

export const SendOutcome = forwardRef<
  Text,
  {
    readonly outcome: SendOutcomeState;
  }
>(function SendOutcome({ outcome }, headingRef) {
  const content =
    outcome.outcome === "submitted"
      ? {
          title: "Submitted",
          message:
            "Sent to the network. Track confirmation in Activity; Wren will not submit it again.",
          tone: "success" as const,
        }
      : outcome.outcome === "uncertain"
        ? {
            title: "Submission uncertain",
            message:
              "The signed request may have been sent. Check its exact hash before retrying.",
            tone: "uncertain" as const,
          }
        : {
            title: "Not submitted",
            message:
              "Wren did not confirm submission. Nothing will retry automatically.",
            tone: "warning" as const,
          };

  const copyHash = async () => {
    const hash = outcome.operation.hash;
    if (!hash) return;
    try {
      const copied = await Clipboard.setStringAsync(hash);
      AccessibilityInfo.announceForAccessibility(
        copied
          ? "Transaction hash copied"
          : "Transaction hash could not be copied",
      );
    } catch {
      AccessibilityInfo.announceForAccessibility(
        "Transaction hash could not be copied",
      );
    }
  };

  return (
    <>
      <Text ref={headingRef} accessibilityRole="header" style={styles.title}>
        {content.title}
      </Text>
      <WrenNotice
        message={content.message}
        title={content.title}
        tone={content.tone}
      />
      {outcome.operation.hash ? (
        <WrenLedgerSection title="Evidence">
          <WrenFactRow
            label="Transaction hash"
            value={outcome.operation.hash}
            valueRole="technical"
          />
          <WrenButton
            label="Copy transaction hash"
            onPress={() => void copyHash()}
            variant="secondary"
          />
        </WrenLedgerSection>
      ) : null}
    </>
  );
});

const styles = StyleSheet.create({
  title: wrenTextStyles.title,
});
