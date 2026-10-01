import assert from "node:assert/strict";
import test from "node:test";

import { REVIEWED_TOKEN_CATALOG_GENERATED_ENTRIES } from "../../domain/reviewedTokenCatalog.generated";

import {
  resolveAssetMarkArtwork,
  resolvePinnedTokenArtworkSvg,
} from "./assetMarkArtwork";

test("never selects branded artwork from a token symbol", () => {
  assert.equal(
    resolveAssetMarkArtwork({
      chainId: "eip155:1",
      contractAddress: "0x0000000000000000000000000000000000000001",
      symbol: "WBTC",
    }),
    undefined,
  );
  assert.equal(
    resolveAssetMarkArtwork({
      chainId: "eip155:8453",
      contractAddress: "0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599",
      symbol: "WBTC",
    }),
    undefined,
  );
  assert.equal(
    resolveAssetMarkArtwork({
      chainId: "eip155:1",
      contractAddress: "0x0000000000000000000000000000000000000001",
      symbol: "ETH",
    }),
    undefined,
  );
});

test("uses Ethereum native artwork only on known Ether-native chains", () => {
  assert.equal(
    resolveAssetMarkArtwork({
      chainId: "eip155:11155111",
      native: true,
      symbol: "sepETH",
    }),
    "ethereum",
  );
  assert.equal(
    resolveAssetMarkArtwork({
      chainId: "eip155:999999",
      native: true,
      symbol: "ETH",
    }),
    undefined,
  );
});

test("bundled reviewed artwork excludes active SVG content and editor metadata", () => {
  for (const entry of REVIEWED_TOKEN_CATALOG_GENERATED_ENTRIES) {
    const sourceSvg = resolvePinnedTokenArtworkSvg(entry);
    if (sourceSvg) {
      assert.match(sourceSvg, /^<svg\b/u);
      assert.doesNotMatch(
        sourceSvg,
        /<(?:script|image|foreignObject|style)\b/iu,
      );
      assert.doesNotMatch(sourceSvg, /(?:inkscape|sodipodi):/iu);
    }
  }
});
