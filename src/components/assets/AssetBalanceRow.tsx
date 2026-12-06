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
  wrenTextStyles,
} from "../../design/wren";
import { AssetMark } from "./AssetMark";
import {
  MASKED_BALANCE_VALUE,
  maskBalanceValue,
} from "./useBalancePrivacyPresentation";

const ASSET_MARK_WIDTH = 34;
const ASSET_ROW_GAP = wrenSpace[2];

export interface AssetBalanceQuote {
  readonly unitPrice: string;
  readonly changePercent: string;
  readonly positionValue: string;
  readonly changeTone: "negative" | "neutral" | "positive";
  readonly accessibilityLabel: string;
}

export function assetBalanceQuoteFromPresentation(
  presentation:
    | Readonly<{
        readonly unitPrice: string;
        readonly changePercent: string;
        readonly changeBasisPoints: bigint | null;
        readonly holdingValue: string;
      }>
    | undefined,
  loading: boolean,
): AssetBalanceQuote {
  if (!presentation) {
    return Object.freeze({
      accessibilityLabel: loading ? "Price loading" : "Price unavailable",
      changePercent: loading ? "…" : "—%",
      changeTone: "neutral" as const,
      positionValue: loading ? "$ …" : "$ —",
      unitPrice: loading ? "$ …" : "$ —",
    });
  }
  const changeTone =
    presentation.changeBasisPoints === null ||
    presentation.changeBasisPoints === 0n
      ? "neutral"
      : presentation.changeBasisPoints > 0n
        ? "positive"
        : "negative";
  return Object.freeze({
    accessibilityLabel: `${presentation.unitPrice} unit price, ${presentation.changePercent} over 24 hours, ${presentation.holdingValue} holding value`,
    changePercent: presentation.changePercent,
    changeTone,
    positionValue: presentation.holdingValue,
    unitPrice: presentation.unitPrice,
  });
}

export function AssetBalanceRow({
  symbol,
  name,
  network,
  amount,
  accessibilityHint,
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
  presentation = "default",
}: {
  readonly symbol: string;
  readonly name: string;
  readonly network: string;
  readonly amount?: string;
  readonly accessibilityHint?: string;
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
  /** Wallet preview follows Perch's compact amount/value hierarchy. */
  readonly presentation?: "default" | "wallet";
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
  const walletPresentation = presentation === "wallet";
  const content = (
    <View style={styles.rowContent}>
      <View accessibilityElementsHidden style={styles.mark}>
        <AssetMark
          chainId={chainId}
          {...(contractAddress ? { contractAddress } : {})}
          native={native}
          size="card"
          symbol={symbol}
        />
      </View>
      <View style={styles.contentColumn}>
        <View
          style={[
            styles.primaryRow,
            quote && styles.primaryRowWithQuote,
            stacked && styles.primaryRowStacked,
          ]}
        >
          <View style={styles.identity}>
            <Text style={styles.name}>{name}</Text>
            {identityDetail ? (
              <Text style={styles.network}>{identityDetail}</Text>
            ) : null}
            {unverified ? (
              <Text style={styles.unverified}>Unverified token labels</Text>
            ) : null}
            {showNetwork ? <Text style={styles.network}>{network}</Text> : null}
          </View>
          {amount === undefined ? null : (
            <View
              style={[styles.amountColumn, stacked && styles.amountStacked]}
            >
              <Text
                adjustsFontSizeToFit
                minimumFontScale={0.68}
                numberOfLines={1}
                style={[styles.amount, stacked && styles.amountTextStacked]}
              >
                {masked ? MASKED_BALANCE_VALUE : amountValue}
                {amountHasSymbol ? (
                  <Text style={styles.amountSymbol}> {symbol}</Text>
                ) : null}
              </Text>
              {detail ? <Text style={styles.detail}>{detail}</Text> : null}
              {walletPresentation && quote ? (
                <Text style={styles.walletPositionValue}>
                  {maskBalanceValue(quote.positionValue, masked)}
                </Text>
              ) : null}
            </View>
          )}
        </View>
        {quote && !walletPresentation ? (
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
              adjustsFontSizeToFit
              minimumFontScale={0.72}
              numberOfLines={1}
              style={[
                styles.positionValue,
                stacked && styles.positionValueStacked,
              ]}
            >
              {maskBalanceValue(quote.positionValue, masked)}
            </Text>
          </View>
        ) : null}
      </View>
    </View>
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
        accessibilityHint ??
        (native
          ? "Opens Send or Receive for this network"
          : "Opens token details")
      }
      accessibilityLabel={accessibilityLabel}
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed && styles.pressed]}
    >
      {content}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    minHeight: 56,
  },
  rowContent: {
    alignItems: "center",
    flexDirection: "row",
    gap: ASSET_ROW_GAP,
    minHeight: 56,
    paddingHorizontal: wrenSpace[3],
    paddingVertical: wrenSpace[1],
  },
  contentColumn: { flex: 1, minWidth: 0 },
  primaryRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: ASSET_ROW_GAP,
    minHeight: 52,
    paddingVertical: 0,
  },
  primaryRowWithQuote: {
    minHeight: 42,
    paddingBottom: 0,
    paddingTop: wrenSpace[1],
  },
  primaryRowStacked: {
    alignItems: "flex-start",
    flexDirection: "column",
    gap: wrenSpace[1],
  },
  mark: {
    alignItems: "center",
    justifyContent: "center",
    width: ASSET_MARK_WIDTH,
  },
  identity: { flex: 1, minWidth: 0 },
  name: {
    color: wrenColors.textPrimary,
    fontFamily: wrenFonts.uiMedium,
    fontSize: 14,
    lineHeight: 19,
  },
  network: {
    ...wrenTextStyles.mono,
    color: wrenColors.textMuted,
    marginTop: 1,
  },
  unverified: {
    ...wrenTextStyles.caption,
    color: wrenColors.warning,
    fontFamily: wrenFonts.uiMedium,
    marginTop: 1,
  },
  amountColumn: {
    alignItems: "flex-end",
    flexShrink: 1,
    maxWidth: "52%",
  },
  amountStacked: {
    alignItems: "flex-start",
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
    ...wrenTextStyles.caption,
    color: wrenColors.textSecondary,
    fontFamily: wrenFonts.uiSemibold,
  },
  detail: {
    ...wrenTextStyles.mono,
    color: wrenColors.textMuted,
    marginTop: 2,
  },
  walletPositionValue: {
    ...wrenTextStyles.mono,
    color: wrenColors.textMuted,
    marginTop: 1,
    textAlign: "right",
  },
  quoteRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: wrenSpace[2],
    justifyContent: "space-between",
    minHeight: 18,
    paddingBottom: 2,
  },
  quoteRowStacked: {
    alignItems: "flex-start",
    flexDirection: "column",
    gap: 0,
  },
  quoteText: {
    ...wrenTextStyles.mono,
    color: wrenColors.textMuted,
    flexShrink: 1,
  },
  quoteChange: {
    ...wrenTextStyles.mono,
    color: wrenColors.textSecondary,
    fontFamily: wrenFonts.monoMedium,
  },
  quotePositive: { color: wrenColors.success },
  quoteNegative: { color: wrenColors.danger },
  positionValue: {
    ...wrenTextStyles.mono,
    color: wrenColors.textMuted,
    flexShrink: 1,
    fontFamily: wrenFonts.monoMedium,
    textAlign: "right",
  },
  positionValueStacked: { textAlign: "left" },
  pressed: { backgroundColor: wrenColors.hover },
});
