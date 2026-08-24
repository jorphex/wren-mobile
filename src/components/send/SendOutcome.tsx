import * as Clipboard from "expo-clipboard";
import { forwardRef } from "react";
import { AccessibilityInfo, StyleSheet, Text } from "react-native";

import type { TransactionOperation } from "../../adapters/sqlite/transactionOperations";
import { compactAddress } from "../../design/addressPresentation";
import { wrenColors, wrenTextStyles } from "../../design/wren";
import { WrenButton } from "../WrenButton";
import { WrenFactRow, WrenLedgerSection } from "../WrenLedger";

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
          message: "Track confirmation in Activity.",
          tone: "success" as const,
        }
      : outcome.outcome === "uncertain"
        ? {
            title: "Submission uncertain",
            message: "May have been sent. Check Activity before retrying.",
            tone: "uncertain" as const,
          }
        : {
            title: "Not submitted",
            message: "Not sent. Nothing will retry automatically.",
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
      <Text
        accessibilityLiveRegion="polite"
        style={[
          styles.message,
          content.tone === "success"
            ? styles.success
            : content.tone === "uncertain"
              ? styles.uncertain
              : styles.warning,
        ]}
      >
        {content.message}
      </Text>
      {outcome.operation.hash ? (
        <WrenLedgerSection title="Transaction">
          <WrenFactRow
            label="Hash"
            value={compactAddress(outcome.operation.hash)}
            valueRole="technical"
          />
          <WrenButton
            accessibilityLabel="Copy full transaction hash"
            label="Copy hash"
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
  message: wrenTextStyles.body,
  success: { color: wrenColors.success },
  uncertain: { color: wrenColors.warning },
  warning: { color: wrenColors.textSecondary },
});
