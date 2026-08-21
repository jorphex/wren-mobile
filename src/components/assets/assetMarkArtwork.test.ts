import assert from "node:assert/strict";
import test from "node:test";

import {
  createAssetIdentityMark,
  resolveAssetMarkArtwork,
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
