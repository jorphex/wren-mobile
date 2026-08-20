import type { Erc20TransferPreflight } from "../../domain/erc20TransferPreflight";
import { formatBaseUnits } from "../../domain/balance";
import { wrenColors, wrenSpace, wrenTextStyles } from "../../design/wren";
import { StyleSheet, Text, View } from "react-native";

export type DormantTokenMaxState = "idle" | "available" | "expired";

export function DormantErc20TransferReview({
  evidence,
  maxState = "idle",
  symbol,
  warnings = [],
}: Readonly<{
  /** Already validated evidence only; this component never prepares or executes a transfer. */
  evidence: Erc20TransferPreflight;
  maxState?: DormantTokenMaxState;
  symbol: string;
  warnings?: readonly string[];
}>) {
  const native = evidence.rail.chain.currency;
  return (
    <View style={styles.flow}>
      <Text accessibilityRole="header" style={styles.title}>
        Review token transfer
      </Text>
      <Text accessibilityLiveRegion="polite" style={styles.note}>
        Token sending is unavailable in this build. Nothing can be signed or
        sent.
      </Text>
      <Fact label="Token" value={`${symbol} · metadata not verified by Wren`} />
      <Fact
        label="Token contract"
        value={evidence.token.contractAddress}
        mono
      />
      <Fact label="Network" value={evidence.rail.chain.name} />
      <Fact label="From" value={evidence.rail.signer.address} mono />
      <Fact label="Send to" value={evidence.transfer.recipient} mono />
      <Fact
        label="Amount"
        value={`${formatBaseUnits(evidence.transfer.amount, evidence.token.decimals)} ${symbol}`}
      />
      <Fact
        label="Maximum native fee"
        value={`${formatBaseUnits(evidence.nativeFeeCoverage.maximumFee, native.decimals)} ${native.symbol}`}
      />
      <Fact
        label="Token balance after"
        value={`${formatBaseUnits(evidence.tokenBalance.after, evidence.token.decimals)} ${symbol}`}
      />
      <Fact
        label="Native balance after maximum fee"
        value={`${formatBaseUnits(evidence.nativeFeeCoverage.remainingMinimum, native.decimals)} ${native.symbol}`}
      />
      <Fact
        label="Valid until"
        value={new Date(evidence.rail.evidence.expiresAtMs).toLocaleString()}
      />
      <Text style={styles.note}>
        {maxState === "available"
          ? "Token Max uses the exact fresh token balance. Native fee is checked at review."
          : maxState === "expired"
            ? "Token Max expired. Refresh token evidence before review."
            : "Native fee is checked at review."}
      </Text>
      {warnings.map((warning) => (
        <Text key={warning} accessibilityRole="alert" style={styles.warning}>
          {warning}
        </Text>
      ))}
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
      <Text style={styles.label}>{label}</Text>
      <Text selectable style={mono ? styles.mono : styles.value}>
        {value}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  flow: { gap: wrenSpace[4] },
  title: wrenTextStyles.title,
  note: { ...wrenTextStyles.small, color: wrenColors.textSecondary },
  fact: {
    borderBottomColor: wrenColors.borderSubtle,
    borderBottomWidth: 1,
    gap: wrenSpace[1],
    paddingBottom: wrenSpace[3],
  },
  label: { ...wrenTextStyles.small, color: wrenColors.textMuted },
  value: { ...wrenTextStyles.body, color: wrenColors.textPrimary },
  mono: { ...wrenTextStyles.mono, color: wrenColors.textPrimary },
  warning: { ...wrenTextStyles.small, color: wrenColors.warning },
});
