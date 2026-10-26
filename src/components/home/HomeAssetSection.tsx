import { WrenIcon } from "../WrenIcon";
import { Pressable, StyleSheet, Text } from "react-native";

import {
  assetPortfolioTokenDefinition,
  formatAssetAmount,
  type AssetPortfolioSnapshot,
} from "../../application/assetPortfolio";
import {
  createAssetPricePresentation,
  type NativeAssetPricePresentation,
} from "../../application/assetPricePresentation";
import { wrenColors, wrenSpace, wrenTextStyles } from "../../design/wren";
import {
  AssetBalanceRow,
  type AssetBalanceQuote,
} from "../assets/AssetBalanceRow";
import { WrenLedgerSection } from "../WrenLedger";

export type HomeWalletAssetInventoryItem =
  | Readonly<{
      assetId: string;
      balanceBaseUnits: bigint | undefined;
      decimals: number;
      kind: "native";
      totalUsdMicros: bigint | undefined;
    }>
  | Readonly<{
      assetId: string;
      balanceBaseUnits: bigint | undefined;
      decimals: number;
      kind: "token";
      token: AssetPortfolioSnapshot["tokens"][number];
      totalUsdMicros: bigint | undefined;
    }>;

export function compareHomeWalletAssets(
  left: HomeWalletAssetInventoryItem,
  right: HomeWalletAssetInventoryItem,
) {
  const leftUsd = left.totalUsdMicros ?? 0n;
  const rightUsd = right.totalUsdMicros ?? 0n;
  if (leftUsd > rightUsd) return -1;
  if (leftUsd < rightUsd) return 1;
  const difference = left.decimals - right.decimals;
  const normalizedLeft =
    difference < 0
      ? (left.balanceBaseUnits ?? 0n) * 10n ** BigInt(-difference)
      : (left.balanceBaseUnits ?? 0n);
  const normalizedRight =
    difference > 0
      ? (right.balanceBaseUnits ?? 0n) * 10n ** BigInt(difference)
      : (right.balanceBaseUnits ?? 0n);
  const amountOrder =
    normalizedLeft > normalizedRight
      ? -1
      : normalizedLeft < normalizedRight
        ? 1
        : 0;
  return amountOrder || left.assetId.localeCompare(right.assetId);
}

export function HomeAssetSection({
  balancesVisible,
  cached,
  chainId,
  hasMore,
  hasUnpriced,
  items,
  nativeBalanceText,
  nativeBalanceUnavailable,
  nativeName,
  nativePrice,
  nativeSymbol,
  networkName,
  onOpenAll,
  onOpenNative,
  onOpenToken,
  refreshFailed,
  requestedPriceAssetIds,
  tokenPrices,
}: Readonly<{
  balancesVisible: boolean;
  cached: boolean;
  chainId: string;
  hasMore: boolean;
  hasUnpriced: boolean;
  items: readonly HomeWalletAssetInventoryItem[];
  nativeBalanceText: string;
  nativeBalanceUnavailable: boolean;
  nativeName: string;
  nativePrice: NativeAssetPricePresentation | undefined;
  nativeSymbol: string;
  networkName: string;
  onOpenAll: () => void;
  onOpenNative: () => void;
  onOpenToken: (contractAddress: string, chainId: string) => void;
  refreshFailed: boolean;
  requestedPriceAssetIds: ReadonlySet<string>;
  tokenPrices: ReadonlyMap<string, NativeAssetPricePresentation>;
}>) {
  const status = nativeBalanceUnavailable
    ? "Native balance unavailable."
    : cached
      ? refreshFailed
        ? "Refresh failed. Last known values remain visible."
        : "Showing last known values."
      : hasUnpriced
        ? "Some assets have no current price."
        : undefined;
  return (
    <WrenLedgerSection
      footer={
        status ? (
          <Text
            accessibilityLiveRegion="polite"
            style={
              nativeBalanceUnavailable || refreshFailed
                ? styles.warning
                : hasUnpriced
                  ? styles.note
                  : styles.cached
            }
          >
            {status}
          </Text>
        ) : undefined
      }
      title="Assets"
    >
      {items.map((item) => {
        if (item.kind === "native") {
          return (
            <AssetBalanceRow
              amount={nativeBalanceText}
              chainId={chainId}
              key={item.assetId}
              masked={!balancesVisible}
              name={nativeName}
              native
              network={networkName}
              onPress={onOpenNative}
              quote={homeAssetQuote(
                nativePrice,
                requestedPriceAssetIds.has(item.assetId),
              )}
              presentation="wallet"
              symbol={nativeSymbol}
            />
          );
        }
        const definition = assetPortfolioTokenDefinition(item.token);
        return (
          <AssetBalanceRow
            amount={
              item.token.balance.phase === "ready"
                ? formatAssetAmount(
                    item.token.balance.snapshot.baseUnits,
                    definition.decimals,
                    definition.symbol,
                    4,
                  )
                : "Unavailable"
            }
            chainId={definition.chainId}
            contractAddress={definition.contractAddress}
            key={item.assetId}
            masked={!balancesVisible}
            name={definition.name}
            network={networkName}
            onPress={() =>
              onOpenToken(definition.contractAddress, definition.chainId)
            }
            quote={homeAssetQuote(
              tokenPrices.get(definition.assetId),
              requestedPriceAssetIds.has(item.assetId),
            )}
            presentation="wallet"
            symbol={definition.symbol}
          />
        );
      })}
      <HomeAssetContinuation hasMore={hasMore} onPress={onOpenAll} />
    </WrenLedgerSection>
  );
}

export function HomeAssetContinuation({
  hasMore = true,
  onPress,
}: Readonly<{ hasMore?: boolean; onPress: () => void }>) {
  return (
    <Pressable
      accessibilityHint="Opens the complete asset list and token management"
      accessibilityLabel={
        hasMore ? "More assets. View all" : "View and manage tokens"
      }
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [styles.continuation, pressed && styles.pressed]}
    >
      <Text style={styles.continuationLabel}>
        {hasMore ? "View all" : "View and manage tokens"}
      </Text>
      <WrenIcon name="chevron-right" size={16} color={wrenColors.textMuted} />
    </Pressable>
  );
}

function homeAssetQuote(
  presentation: ReturnType<typeof createAssetPricePresentation> | undefined,
  loading: boolean,
): AssetBalanceQuote {
  if (!presentation) {
    return Object.freeze({
      unitPrice: loading ? "$ …" : "$ —",
      changePercent: loading ? "…" : "—%",
      positionValue: loading ? "$ …" : "$ —",
      changeTone: "neutral",
      accessibilityLabel: loading ? "Price loading" : "Price unavailable",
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
    unitPrice: presentation.unitPrice,
    changePercent: presentation.changePercent,
    positionValue: presentation.holdingValue,
    changeTone,
    accessibilityLabel: `${presentation.unitPrice} unit price, ${presentation.changePercent} over 24 hours, ${presentation.holdingValue} holding value`,
  });
}

const styles = StyleSheet.create({
  continuation: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
    minHeight: 52,
    paddingHorizontal: wrenSpace[3],
    paddingVertical: wrenSpace[2],
  },
  continuationAction: {
    ...wrenTextStyles.small,
    color: wrenColors.gold,
  },
  continuationLabel: {
    ...wrenTextStyles.small,
    color: wrenColors.textMuted,
  },
  cached: { ...wrenTextStyles.caption, color: wrenColors.warning },
  warning: { ...wrenTextStyles.caption, color: wrenColors.warning },
  note: { ...wrenTextStyles.caption, color: wrenColors.textMuted },
  pressed: { backgroundColor: wrenColors.hover },
});
