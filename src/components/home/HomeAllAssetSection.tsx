import { StyleSheet, Text } from "react-native";

import {
  type AssetBalanceQuote,
  AssetBalanceRow,
} from "../assets/AssetBalanceRow";
import { WrenListSection } from "../WrenLedger";
import { wrenColors, wrenTextStyles } from "../../design/wren";
import { HomeAssetContinuation } from "./HomeAssetSection";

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
  error,
  hasMore,
  hasUnavailable,
  hasUnpriced,
  items,
  loading,
  onOpenAll,
  onOpenNative,
  onOpenToken,
  pricesStale,
}: Readonly<{
  balancesVisible: boolean;
  balancesStale: boolean;
  cached: boolean;
  error: string | undefined;
  hasMore: boolean;
  hasUnavailable: boolean;
  hasUnpriced: boolean;
  items: readonly HomeAllAssetPreviewItem[];
  loading: boolean;
  onOpenAll: () => void;
  onOpenNative: (chainId: string) => void;
  onOpenToken: (contractAddress: string, chainId: string) => void;
  pricesStale: boolean;
}>) {
  const status = error
    ? error
    : hasUnavailable
      ? "Some balances are unavailable."
      : cached || balancesStale || pricesStale
        ? "Some values are last known."
        : loading
          ? "Refreshing balances…"
          : hasUnpriced
            ? "Some assets have no current price."
            : undefined;
  const warning = Boolean(error || hasUnavailable);
  return (
    <WrenListSection
      footer={
        status ? (
          <Text
            accessibilityLiveRegion="polite"
            {...(warning ? { accessibilityRole: "alert" as const } : {})}
            style={
              warning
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
              : () => onOpenNative(item.chainId)
          }
          quote={item.quote}
          presentation="wallet"
          showNetwork
          symbol={item.symbol}
          unverified={item.unverified}
        />
      ))}
      {hasMore ? <HomeAssetContinuation onPress={onOpenAll} /> : null}
    </WrenListSection>
  );
}

const styles = StyleSheet.create({
  cached: { ...wrenTextStyles.caption, color: wrenColors.warning },
  warning: { ...wrenTextStyles.caption, color: wrenColors.warning },
  note: { ...wrenTextStyles.caption, color: wrenColors.textMuted },
});
