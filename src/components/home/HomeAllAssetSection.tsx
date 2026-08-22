import { Pressable, StyleSheet, Text } from "react-native";

import {
  type AssetBalanceQuote,
  AssetBalanceRow,
} from "../assets/AssetBalanceRow";
import { WrenLedgerSection } from "../WrenLedger";
import {
  wrenColors,
  wrenRadii,
  wrenSpace,
  wrenTextStyles,
} from "../../design/wren";

export type HomeAllAssetPreviewItem = Readonly<{
  assetId: string;
  amount: string;
  chainId: string;
  contractAddress?: string;
  name: string;
  native: boolean;
  network: string;
  quote: AssetBalanceQuote;
  symbol: string;
  unverified: boolean;
}>;

/** Preview rows retain their source network because symbol collisions are normal. */
export function HomeAllAssetSection({
  balancesVisible,
  balancesStale,
  cached,
  count,
  error,
  hasUnavailable,
  hasUnpriced,
  items,
  loading,
  onOpenAll,
  onOpenToken,
  pricesStale,
}: Readonly<{
  balancesVisible: boolean;
  balancesStale: boolean;
  cached: boolean;
  count: number;
  error: string | undefined;
  hasUnavailable: boolean;
  hasUnpriced: boolean;
  items: readonly HomeAllAssetPreviewItem[];
  loading: boolean;
  onOpenAll: () => void;
  onOpenToken: (contractAddress: string, chainId: string) => void;
  pricesStale: boolean;
}>) {
  const assetCountLabel = `${count} ${count === 1 ? "asset" : "assets"}`;
  return (
    <WrenLedgerSection
      accessory={
        <Pressable
          accessibilityHint="View and manage the complete asset list"
          accessibilityLabel={`View all ${assetCountLabel} across enabled networks`}
          accessibilityRole="button"
          onPress={onOpenAll}
          style={({ pressed }) => [styles.action, pressed && styles.pressed]}
        >
          <Text style={styles.actionLabel}>{assetCountLabel}</Text>
        </Pressable>
      }
      footer={
        cached ||
        balancesStale ||
        loading ||
        error ||
        pricesStale ||
        hasUnavailable ||
        hasUnpriced ? (
          <>
            {cached ? (
              <Text accessibilityLiveRegion="polite" style={styles.cached}>
                Showing last known balances while Wren refreshes.
              </Text>
            ) : null}
            {balancesStale && !cached ? (
              <Text accessibilityLiveRegion="polite" style={styles.cached}>
                Some balances are last known. Refresh did not cover them.
              </Text>
            ) : null}
            {loading && !cached ? (
              <Text accessibilityLiveRegion="polite" style={styles.cached}>
                Loading balances for enabled networks…
              </Text>
            ) : null}
            {error ? (
              <Text accessibilityRole="alert" style={styles.warning}>
                {error}
              </Text>
            ) : null}
            {pricesStale ? (
              <Text accessibilityLiveRegion="polite" style={styles.cached}>
                Showing last known prices. Refresh failed.
              </Text>
            ) : null}
            {hasUnavailable ? (
              <Text style={styles.warning}>Some balances are unavailable.</Text>
            ) : null}
            {hasUnpriced ? (
              <Text style={styles.note}>
                Some assets have no current price.
              </Text>
            ) : null}
          </>
        ) : undefined
      }
      title="Assets"
    >
      {items.map((item) => (
        <AssetBalanceRow
          amount={item.amount}
          chainId={item.chainId}
          {...(item.contractAddress
            ? { contractAddress: item.contractAddress }
            : {})}
          key={item.assetId}
          masked={!balancesVisible}
          name={item.name}
          native={item.native}
          network={item.network}
          onPress={
            item.contractAddress
              ? () => onOpenToken(item.contractAddress as string, item.chainId)
              : onOpenAll
          }
          quote={item.quote}
          showNetwork
          symbol={item.symbol}
          unverified={item.unverified}
        />
      ))}
    </WrenLedgerSection>
  );
}

const styles = StyleSheet.create({
  action: {
    alignItems: "center",
    borderRadius: wrenRadii.control,
    justifyContent: "center",
    minHeight: 48,
    minWidth: 72,
    paddingHorizontal: wrenSpace[2],
  },
  actionLabel: { ...wrenTextStyles.small, color: wrenColors.gold },
  cached: { ...wrenTextStyles.caption, color: wrenColors.warning },
  warning: { ...wrenTextStyles.caption, color: wrenColors.warning },
  note: { ...wrenTextStyles.caption, color: wrenColors.textMuted },
  pressed: { backgroundColor: wrenColors.hover },
});
