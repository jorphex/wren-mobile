import {
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";

import {
  wrenColors,
  wrenFonts,
  wrenSpace,
  wrenTextScale,
} from "../../design/wren";
import { AssetMark, assetChainColorFor } from "./AssetMark";
import { MASKED_BALANCE_VALUE, maskBalanceValue } from "./useBalancePrivacyPresentation";

export interface AssetBalanceQuote {
  readonly unitPrice: string;
  readonly changePercent: string;
  readonly positionValue: string;
  readonly changeTone: "negative" | "neutral" | "positive";
  readonly accessibilityLabel: string;
}

export function AssetBalanceRow({
  symbol,
  name,
  network,
  amount,
  identityDetail,
  detail,
  chainId,
  contractAddress,
  native = false,
  unverified = false,
  masked = false,
  showNetwork = false,
  onPress,
  quote,
}: {
  readonly symbol: string;
  readonly name: string;
  readonly network: string;
  readonly amount?: string;
  readonly identityDetail?: string;
  readonly detail?: string;
  readonly chainId: string;
  readonly contractAddress?: string;
  readonly native?: boolean;
  readonly unverified?: boolean;
  /** Global privacy masks account-derived balance, value, and change only. */
  readonly masked?: boolean;
  readonly showNetwork?: boolean;
  readonly onPress?: () => void;
  readonly quote?: AssetBalanceQuote;
}) {
  const { fontScale } = useWindowDimensions();
  const stacked = fontScale >= wrenTextScale.large;
  const amountSuffix = ` ${symbol}`;
  const amountHasSymbol = amount?.endsWith(amountSuffix) ?? false;
  const amountValue =
    amount === undefined
      ? undefined
      : amountHasSymbol
        ? amount.slice(0, -amountSuffix.length)
        : amount;
  const accessibilityLabel = [
    name,
    symbol,
    identityDetail,
    `on ${network}`,
    unverified ? "contract-reported token labels, not verified" : undefined,
    masked ? "account balance and holding value hidden" : amount,
    detail,
    masked && quote
      ? `Unit price ${quote.unitPrice}. Change and holding value hidden.`
      : quote?.accessibilityLabel,
  ]
    .filter(Boolean)
    .join(", ");
  const content = (
    <>
      <View
        style={[
          styles.primaryRow,
          quote && styles.primaryRowWithQuote,
          stacked && styles.primaryRowStacked,
        ]}
      >
        <View accessibilityElementsHidden style={styles.mark}>
          <AssetMark
            chainId={chainId}
            {...(contractAddress ? { contractAddress } : {})}
            native={native}
            symbol={symbol}
          />
        </View>
        <View style={styles.identity}>
          <Text style={styles.name}>{name}</Text>
          {identityDetail ? (
            <Text style={styles.network}>{identityDetail}</Text>
          ) : null}
          {unverified ? (
            <Text style={styles.unverified}>Unverified token labels</Text>
          ) : null}
          {showNetwork ? (
            <Text
              style={[styles.network, { color: assetChainColorFor(chainId) }]}
            >
              {network}
            </Text>
          ) : null}
        </View>
        {amount === undefined ? null : (
          <View style={[styles.amountColumn, stacked && styles.amountStacked]}>
            <Text style={[styles.amount, stacked && styles.amountTextStacked]}>
              {masked ? MASKED_BALANCE_VALUE : amountValue}
              {amountHasSymbol ? (
                <Text style={styles.amountSymbol}> {symbol}</Text>
              ) : null}
            </Text>
            {detail ? <Text style={styles.detail}>{detail}</Text> : null}
          </View>
        )}
      </View>
      {quote ? (
        <View
          accessibilityElementsHidden
          style={[styles.quoteRow, stacked && styles.quoteRowStacked]}
        >
          <Text style={styles.quoteText}>
            {quote.unitPrice}{" "}
            <Text
              style={[
                styles.quoteChange,
                quote.changeTone === "positive" && styles.quotePositive,
                quote.changeTone === "negative" && styles.quoteNegative,
              ]}
            >
              ({masked ? MASKED_BALANCE_VALUE : quote.changePercent})
            </Text>
          </Text>
          <Text
            style={[
              styles.positionValue,
              stacked && styles.positionValueStacked,
            ]}
          >
            {maskBalanceValue(quote.positionValue, masked)}
          </Text>
        </View>
      ) : null}
    </>
  );

  if (!onPress) {
    return (
      <View
        accessible
        accessibilityLabel={accessibilityLabel}
        style={styles.row}
      >
        {content}
      </View>
    );
  }
  return (
    <Pressable
      accessibilityHint={
        native ? "View asset details" : "View token details"
      }
      accessibilityLabel={accessibilityLabel}
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [
        styles.row,
        pressed && styles.pressed,
      ]}
    >
      {content}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { minHeight: 60 },
  primaryRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: wrenSpace[3],
    minHeight: 60,
    paddingVertical: wrenSpace[2],
  },
  primaryRowWithQuote: {
    minHeight: 42,
    paddingBottom: 0,
    paddingTop: wrenSpace[1],
  },
  primaryRowStacked: { alignItems: "flex-start", flexWrap: "wrap" },
  mark: { alignItems: "center", justifyContent: "center", width: 32 },
  identity: { flex: 1, minWidth: 0 },
  name: {
    color: wrenColors.textPrimary,
    fontFamily: wrenFonts.uiSemibold,
    fontSize: 15,
    lineHeight: 20,
  },
  network: {
    fontFamily: wrenFonts.uiMedium,
    fontSize: 10,
    letterSpacing: 0.7,
    lineHeight: 14,
    marginTop: 1,
    textTransform: "uppercase",
  },
  unverified: {
    color: wrenColors.warning,
    fontFamily: wrenFonts.uiMedium,
    fontSize: 10,
    lineHeight: 14,
    marginTop: 1,
  },
  amountColumn: {
    alignItems: "flex-end",
    flexShrink: 1,
    maxWidth: "52%",
  },
  amountStacked: {
    alignItems: "flex-start",
    marginLeft: 44,
    maxWidth: undefined,
    width: "100%",
  },
  amount: {
    color: wrenColors.textPrimary,
    flexShrink: 1,
    fontFamily: wrenFonts.monoMedium,
    fontSize: 14,
    lineHeight: 19,
    textAlign: "right",
  },
  amountTextStacked: { textAlign: "left" },
  amountSymbol: {
    color: wrenColors.textSecondary,
    fontFamily: wrenFonts.uiSemibold,
    fontSize: 11,
  },
  detail: {
    color: wrenColors.textMuted,
    fontFamily: wrenFonts.monoRegular,
    fontSize: 10,
    lineHeight: 14,
    marginTop: 2,
  },
  quoteRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: wrenSpace[2],
    justifyContent: "space-between",
    minHeight: 18,
    paddingBottom: 2,
    paddingLeft: 44,
  },
  quoteRowStacked: {
    alignItems: "flex-start",
    flexDirection: "column",
    gap: 0,
  },
  quoteText: {
    color: wrenColors.textMuted,
    flexShrink: 1,
    fontFamily: wrenFonts.monoRegular,
    fontSize: 11,
    lineHeight: 16,
  },
  quoteChange: {
    color: wrenColors.textSecondary,
    fontFamily: wrenFonts.monoMedium,
    fontSize: 11,
    lineHeight: 16,
  },
  quotePositive: { color: wrenColors.success },
  quoteNegative: { color: wrenColors.danger },
  positionValue: {
    color: wrenColors.textMuted,
    flexShrink: 1,
    fontFamily: wrenFonts.monoMedium,
    fontSize: 12,
    lineHeight: 16,
    textAlign: "right",
  },
  positionValueStacked: { textAlign: "left" },
  pressed: { backgroundColor: wrenColors.hover },
});
