import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  findReviewedTokenCatalogEntry,
  REVIEWED_TOKEN_CATALOG_REVISION,
  reviewedTokenCatalogForChain,
} from "./reviewedTokenCatalog";

describe("reviewed token catalog", () => {
  it("keeps a small unique Ethereum candidate set", () => {
    const entries = reviewedTokenCatalogForChain("eip155:1");
    assert.equal(REVIEWED_TOKEN_CATALOG_REVISION, 1);
    assert.equal(entries.length, 4);
    assert.equal(
      new Set(entries.map(({ definition }) => definition.assetId)).size,
      4,
    );
    assert.deepEqual(
      entries.map(({ definition }) => definition.symbol),
      ["USDC", "USDT", "DAI", "WBTC"],
    );
    assert.ok(
      entries.every(
        ({ definition }) =>
          definition.chainId === "eip155:1" &&
          definition.contractAddress !==
            "0x0000000000000000000000000000000000000000",
      ),
    );
  });

  it("does not claim unsupported-chain discovery", () => {
    assert.deepEqual(reviewedTokenCatalogForChain("eip155:8453"), []);
    assert.equal(
      findReviewedTokenCatalogEntry(
        "eip155:1",
        "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",
      )?.definition.symbol,
      "USDC",
    );
  });
});
