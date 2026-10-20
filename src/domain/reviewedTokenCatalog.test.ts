import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  findReviewedTokenCatalogEntry,
  assertReviewedTokenCatalogCapacity,
  reviewedTokenCatalogForChain,
} from "./reviewedTokenCatalog";
import { reviewedTokenMulticallForChain } from "./reviewedTokenMulticallPolicy";

describe("reviewed token catalog", () => {
  it("keeps small, unique candidate sets on only code-pinned supported chains", () => {
    const mainnet = reviewedTokenCatalogForChain("eip155:1");
    const optimism = reviewedTokenCatalogForChain("eip155:10");
    const base = reviewedTokenCatalogForChain("eip155:8453");
    const arbitrum = reviewedTokenCatalogForChain("eip155:42161");
    const polygon = reviewedTokenCatalogForChain("eip155:137");
    assert.equal(mainnet.length, 25);
    assert.equal(optimism.length, 8);
    assert.equal(base.length, 16);
    assert.equal(arbitrum.length, 8);
    assert.equal(polygon.length, 10);
    const entries = [...mainnet, ...optimism, ...base, ...arbitrum, ...polygon];
    assert.equal(entries.length, 67);
    assert.equal(
      new Set(entries.map(({ definition }) => definition.assetId)).size,
      67,
    );
    assert.equal(
      entries.some(({ definition }) => definition.symbol === "WETH"),
      true,
    );
    assert.equal(
      entries.some(({ definition }) => definition.symbol === "PYUSD"),
      true,
    );
    assert.equal(
      new Set(entries.map(({ definition }) => definition.chainId)).size,
      5,
    );
    assert.equal(
      entries.every(({ definition }) =>
        Boolean(reviewedTokenMulticallForChain(definition.chainId)),
      ),
      true,
    );
    assert.ok(
      entries.every(
        ({ definition }) =>
          [
            "eip155:1",
            "eip155:10",
            "eip155:137",
            "eip155:8453",
            "eip155:42161",
          ].includes(definition.chainId) &&
          definition.contractAddress !==
            "0x0000000000000000000000000000000000000000",
      ),
    );
  });

  it("rejects a twenty-sixth reviewed candidate on one chain", () => {
    assert.throws(
      () =>
        assertReviewedTokenCatalogCapacity(
          Array.from({ length: 26 }, () => ({ chainId: "eip155:1" })),
        ),
      /per-chain entry capacity/u,
    );
  });

  it("does not claim discovery on unpinned chains", () => {
    assert.deepEqual(reviewedTokenCatalogForChain("eip155:100"), []);
    assert.deepEqual(reviewedTokenCatalogForChain("eip155:747474"), []);
    assert.deepEqual(reviewedTokenCatalogForChain("eip155:11155111"), []);
    assert.equal(
      findReviewedTokenCatalogEntry(
        "eip155:1",
        "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",
      )?.definition.symbol,
      "USDC",
    );
  });
});
