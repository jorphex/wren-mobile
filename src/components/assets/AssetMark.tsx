import { useState } from "react";
import { Image, StyleSheet, Text, View } from "react-native";
import Svg, { Path, SvgXml } from "react-native-svg";

import { wrenColors, wrenFonts } from "../../design/wren";
import {
  createAssetIdentityMark,
  resolveAssetMarkArtwork,
  resolvePinnedTokenArtworkSvg,
  type AssetMarkArtwork,
} from "./assetMarkArtwork";

const ARTWORK_SOURCES: Readonly<
  Record<Exclude<AssetMarkArtwork, "ethereum">, number>
> = Object.freeze({
  aave: require("../../../assets/tokens/ethereum-mainnet/aave.png") as number,
  "base-yvusdc-h":
    require("../../../assets/tokens/desktop/base-yvusdc-h.png") as number,
  dai: require("../../../assets/tokens/ethereum-mainnet/dai.png") as number,
  "ethereum-ybold":
    require("../../../assets/tokens/desktop/ethereum-ybold.png") as number,
  "ethereum-yvusd":
    require("../../../assets/tokens/desktop/ethereum-yvusd.png") as number,
  "ethereum-yvusds-1":
    require("../../../assets/tokens/desktop/ethereum-yvusds-1.png") as number,
  "ethereum-yvweth-1":
    require("../../../assets/tokens/desktop/ethereum-yvweth-1.png") as number,
  "katana-yvvbeth":
    require("../../../assets/tokens/desktop/katana-yvvbeth.png") as number,
  "katana-yvvbusdc":
    require("../../../assets/tokens/desktop/katana-yvvbusdc.png") as number,
  "katana-yvvbusdt":
    require("../../../assets/tokens/desktop/katana-yvvbusdt.png") as number,
  steth: require("../../../assets/tokens/ethereum-mainnet/steth.png") as number,
  usdt: require("../../../assets/tokens/ethereum-mainnet/usdt.png") as number,
  wbtc: require("../../../assets/tokens/ethereum-mainnet/wbtc.png") as number,
  weth: require("../../../assets/tokens/ethereum-mainnet/weth.png") as number,
});

export const assetChainColorFor = (chainId: string) => {
  switch (chainId) {
    case "eip155:1":
      return wrenColors.chainEthereum;
    case "eip155:10":
      return wrenColors.chainOptimism;
    case "eip155:100":
      return wrenColors.chainGnosis;
    case "eip155:137":
      return wrenColors.chainPolygon;
    case "eip155:8453":
      return wrenColors.chainBase;
    case "eip155:42161":
      return wrenColors.chainArbitrum;
    case "eip155:747474":
      return wrenColors.chainKatana;
    case "eip155:84532":
    case "eip155:11155111":
    case "eip155:11155420":
      return wrenColors.chainTestnet;
    default:
      return wrenColors.chainCustom;
  }
};

export function AssetMark({
  chainColor,
  chainId,
  contractAddress,
  native = false,
  showChain = true,
  size = "standard",
  symbol,
}: {
  readonly chainColor?: string;
  readonly chainId: string;
  readonly contractAddress?: string;
  readonly native?: boolean;
  readonly showChain?: boolean;
  readonly size?: "standard" | "card" | "hero";
  readonly symbol: string;
}) {
  const geometry =
    size === "hero"
      ? { outer: 48, glyph: 46, artwork: 35, ethereum: 27, identity: 35 }
      : size === "card"
        ? { outer: 34, glyph: 32, artwork: 24, ethereum: 19, identity: 24 }
        : { outer: 32, glyph: 30, artwork: 22, ethereum: 18, identity: 22 };
  const artwork = resolveAssetMarkArtwork({
    chainId,
    ...(contractAddress ? { contractAddress } : {}),
    native,
    symbol,
  });
  const tokenSvg = resolvePinnedTokenArtworkSvg({
    chainId,
    ...(contractAddress ? { contractAddress } : {}),
    native,
  });
  const artworkKey = tokenSvg
    ? `${chainId}:${contractAddress?.toLowerCase() ?? "native"}:pinned-svg`
    : artwork
      ? `${chainId}:${contractAddress?.toLowerCase() ?? "native"}:${artwork}`
      : undefined;
  const [failedArtworkKey, setFailedArtworkKey] = useState<string>();
  const visibleTokenSvg =
    failedArtworkKey === artworkKey ? undefined : tokenSvg;
  const visibleArtwork = visibleTokenSvg
    ? undefined
    : failedArtworkKey === artworkKey
      ? undefined
      : artwork;
  const identityMark = visibleArtwork
    ? undefined
    : createAssetIdentityMark(contractAddress, symbol);
  const fallback = Array.from(symbol.trim())[0]?.toUpperCase() ?? "?";

  return (
    <View
      accessibilityLabel={`${symbol} asset`}
      accessibilityRole="image"
      style={[styles.outer, { height: geometry.outer, width: geometry.outer }]}
    >
      <View
        style={[
          styles.glyph,
          { height: geometry.glyph, width: geometry.glyph },
          (visibleTokenSvg || visibleArtwork) && styles.artworkGlyph,
        ]}
      >
        {visibleArtwork === "ethereum" ? (
          <Svg
            accessibilityElementsHidden
            height={geometry.ethereum}
            importantForAccessibility="no-hide-descendants"
            viewBox="0 0 84 84"
            width={geometry.ethereum}
          >
            <Path
              d="M69.7 37.4 43.2 1.6c-.4-.8-1.3-1.1-2.1-.7-.3.1-.5.4-.7.7L13.8 37.4c-.5.7-.2 1.7.5 2.1h.1L41 53.1c.5.3 1.2.3 1.7 0l26.6-13.6c.7-.4.9-1.3.4-2.1ZM67.6 50.2 42.8 64.4c-.6.4-1.4.4-1.9 0L16 50.2c-.3-.2-.7-.2-.9.1-.2.3-.2.7.1.9l25.1 31.1c.6.9 1.7 1.1 2.6.6.2-.1.4-.3.6-.6l25-31.1c.3-.2.3-.6.1-.9-.3-.3-.7-.3-1-.1Z"
              fill={wrenColors.textPrimary}
            />
          </Svg>
        ) : visibleTokenSvg ? (
          <SvgXml
            height={geometry.artwork}
            width={geometry.artwork}
            xml={visibleTokenSvg}
          />
        ) : visibleArtwork ? (
          <Image
            accessibilityIgnoresInvertColors
            onError={() => {
              if (artworkKey) setFailedArtworkKey(artworkKey);
            }}
            source={ARTWORK_SOURCES[visibleArtwork]}
            style={{
              height: geometry.artwork,
              resizeMode: "contain",
              width: geometry.artwork,
            }}
          />
        ) : identityMark ? (
          <View
            style={[
              styles.identityMark,
              {
                backgroundColor: identityMark.background,
                height: geometry.identity,
                width: geometry.identity,
              },
            ]}
          >
            <View
              style={[
                styles.identityAccent,
                {
                  backgroundColor: identityMark.accent,
                  transform: [{ rotate: identityMark.rotation }],
                },
              ]}
            />
            <Text
              accessibilityElementsHidden
              style={[styles.identityGlyph, { color: identityMark.foreground }]}
            >
              {identityMark.glyph}
            </Text>
          </View>
        ) : (
          <Text accessibilityElementsHidden style={styles.fallback}>
            {fallback}
          </Text>
        )}
      </View>
      {showChain ? (
        <View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={[
            styles.chain,
            { backgroundColor: chainColor ?? assetChainColorFor(chainId) },
          ]}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  outer: {
    alignItems: "center",
    justifyContent: "center",
    position: "relative",
  },
  glyph: {
    alignItems: "center",
    backgroundColor: "rgba(20, 26, 22, 0.72)",
    borderColor: wrenColors.borderSubtle,
    borderRadius: 15,
    borderWidth: 1,
    justifyContent: "center",
    overflow: "hidden",
  },
  artworkGlyph: {
    backgroundColor: "transparent",
    borderColor: "transparent",
  },
  identityMark: {
    alignItems: "center",
    borderRadius: 15,
    justifyContent: "center",
    overflow: "hidden",
  },
  identityAccent: {
    height: 12,
    opacity: 0.42,
    position: "absolute",
    width: 46,
  },
  identityGlyph: {
    // Identity-mark geometry, not functional copy; the row carries the label.
    fontFamily: wrenFonts.monoSemibold,
    fontSize: 10,
    lineHeight: 14,
    textShadowColor: "rgba(0, 0, 0, 0.28)",
    textShadowOffset: { height: 1, width: 0 },
    textShadowRadius: 1,
  },
  fallback: {
    color: wrenColors.textPrimary,
    fontFamily: wrenFonts.monoSemibold,
    fontSize: 12,
    lineHeight: 16,
  },
  chain: {
    borderColor: wrenColors.walletCanvas,
    borderRadius: 6,
    borderWidth: 2,
    bottom: -2,
    height: 12,
    position: "absolute",
    right: -2,
    width: 12,
  },
});
