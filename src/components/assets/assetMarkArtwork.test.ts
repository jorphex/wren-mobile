import assert from "node:assert/strict";
import test from "node:test";

import { REVIEWED_TOKEN_CATALOG_GENERATED_ENTRIES } from "../../domain/reviewedTokenCatalog.generated";

import {
  createAssetIdentityMark,
  PINNED_TOKEN_ARTWORK_PROVENANCE,
  resolveAssetMarkArtwork,
  resolvePinnedTokenArtworkSvg,
} from "./assetMarkArtwork";

test("resolves native Ethereum and exact reviewed contract artwork", () => {
  assert.equal(
    resolveAssetMarkArtwork({
      chainId: "eip155:1",
      native: true,
      symbol: "ETH",
    }),
    "ethereum",
  );
  assert.equal(
    resolveAssetMarkArtwork({
      chainId: "eip155:1",
      contractAddress: "0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599",
      symbol: "WBTC",
    }),
    "wbtc",
  );
  assert.equal(
    resolveAssetMarkArtwork({
      chainId: "eip155:1",
      contractAddress: "0xae7ab96520DE3A18E5e111B5EaAb095312D7fE84",
      symbol: "stETH",
    }),
    "steth",
  );
});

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

test("uses fixed desktop identities and built-in Ether-native chains only", () => {
  assert.equal(
    resolveAssetMarkArtwork({
      chainId: "eip155:8453",
      contractAddress: "0x833589fCD6eDb6E08f4c7C32D4f71b54bDa02913",
      symbol: "USDC",
    }),
    "base-yvusdc-h",
  );
  assert.equal(
    resolveAssetMarkArtwork({
      chainId: "eip155:8453",
      contractAddress: "0x4200000000000000000000000000000000000006",
      symbol: "WETH",
    }),
    "weth",
  );
  assert.equal(
    resolveAssetMarkArtwork({
      chainId: "eip155:8453",
      contractAddress: "0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb",
      symbol: "DAI",
    }),
    "dai",
  );
  assert.equal(
    resolveAssetMarkArtwork({
      chainId: "eip155:137",
      contractAddress: "0xc2132D05D31c914a87C6611C10748AEb04B58e8F",
      symbol: "USDT",
    }),
    "usdt",
  );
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

test("creates stable local identity marks for exact contracts without artwork", () => {
  const address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
  const first = createAssetIdentityMark(address, "USDC");
  const second = createAssetIdentityMark(address.toLowerCase(), "USDC");
  assert.deepEqual(first, second);
  assert.equal(first?.glyph, "US");
  assert.equal(createAssetIdentityMark(undefined, "USDC"), undefined);
  assert.equal(createAssetIdentityMark("0x1234", "USDC"), undefined);
});

test("covers every safely-bundled exact reviewed identity from the pinned Yearn source", () => {
  assert.equal(REVIEWED_TOKEN_CATALOG_GENERATED_ENTRIES.length, 67);
  assert.equal(
    PINNED_TOKEN_ARTWORK_PROVENANCE.commit,
    "8d11453565e1abcbaba76334649281a97383b882",
  );
  assert.equal(PINNED_TOKEN_ARTWORK_PROVENANCE.license, "MIT");

  const unavailable: string[] = [];
  let covered = 0;
  for (const entry of REVIEWED_TOKEN_CATALOG_GENERATED_ENTRIES) {
    const sourceSvg = resolvePinnedTokenArtworkSvg(entry);
    const identity =
      entry.chainId + "/erc20:" + entry.contractAddress.toLowerCase();
    if (sourceSvg) {
      covered += 1;
      assert.match(sourceSvg, /^<svg\b/u);
      assert.doesNotMatch(
        sourceSvg,
        /<(?:script|image|foreignObject|style)\b/iu,
      );
      assert.doesNotMatch(sourceSvg, /(?:inkscape|sodipodi):/iu);
    } else {
      unavailable.push(identity);
    }
  }

  assert.equal(covered, 49);
  assert.deepEqual(unavailable, [
    "eip155:1/erc20:0x3432b6a60d23ca0dfca7761b7ab56459d9c964d0",
    "eip155:1/erc20:0x6982508145454ce325ddbe47a25d4ec3d2311933",
    "eip155:1/erc20:0x95ad61b0a150d79219dcf64e1e6cc01f0b64c4ce",
    "eip155:1/erc20:0xc18360217d8f7ab5e7c516566761ea12ce7f9d72",
    "eip155:1/erc20:0xc944e90c64b2c07662a292be6244bdf05cda44a7",
    "eip155:1/erc20:0xd33526068d116ce69f19a9ee46f0bd304f21a51f",
    "eip155:137/erc20:0x1bfd67037b42cf73acf2047067bd4f2c47d9bfd6",
    "eip155:137/erc20:0x53e0bca35ec356bd5dddfebbd1fc0fd03fabad39",
    "eip155:137/erc20:0x6985884c4392d348587b19cb9eaaf157f13271cd",
    "eip155:42161/erc20:0x00000000efe302beaa2b3e6e1b18d08d69a9012a",
    "eip155:42161/erc20:0x539bde0d7dbd336b79148aa742883198bbf60342",
    "eip155:42161/erc20:0x6985884c4392d348587b19cb9eaaf157f13271cd",
    "eip155:42161/erc20:0xca5ca9083702c56b481d1eec86f1776fdbd2e594",
    "eip155:42161/erc20:0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf",
    "eip155:42161/erc20:0xfc5a1a6eb076a2c7ad06ed22c90d7e710e35ad0a",
    "eip155:8453/erc20:0x3bb4445d30ac020a84c1b5a8a2c6248ebc9779d0",
    "eip155:8453/erc20:0x940181a94a35a4569e4529a3cdfb74e38fd98631",
    "eip155:8453/erc20:0xef4461891dfb3ac8572ccf7c794664a8dd927945",
  ]);
});
