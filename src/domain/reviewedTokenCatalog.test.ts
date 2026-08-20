import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { REVIEWED_TOKEN_CATALOG_GENERATED_ENTRIES } from "./reviewedTokenCatalog.generated";
import {
  findReviewedTokenCatalogEntry,
  assertReviewedTokenCatalogCapacity,
  REVIEWED_TOKEN_CATALOG_PROVENANCE,
  REVIEWED_TOKEN_CATALOG_REVISION,
  reviewedTokenCatalogForChain,
} from "./reviewedTokenCatalog";

describe("reviewed token catalog", () => {
  it("keeps a small unique Ethereum candidate set", () => {
    const entries = reviewedTokenCatalogForChain("eip155:1");
    assert.equal(REVIEWED_TOKEN_CATALOG_REVISION, 3);
    assert.equal(entries.length, 25);
    assert.equal(
      new Set(entries.map(({ definition }) => definition.assetId)).size,
      25,
    );
    assert.equal(
      entries.some(({ definition }) => definition.symbol === "WETH"),
      true,
    );
    assert.equal(
      entries.some(({ definition }) => definition.symbol === "PYUSD"),
      true,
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

  it("pins source provenance, normalised digest, and conservative bounds", () => {
    assert.deepEqual(REVIEWED_TOKEN_CATALOG_PROVENANCE, {
      source: "uniswap-default-token-list-e63761b2-reviewed-subset",
      commit: "e63761b2f72f8964e6b9e075f3e3a52ef05b49db",
      license: "GPL-3.0-or-later",
      locator:
        "https://github.com/Uniswap/default-token-list/blob/e63761b2f72f8964e6b9e075f3e3a52ef05b49db/src/tokens/mainnet.json",
      normalizedSha256:
        "7ad594e4d7fa33409a34dafd9058dd3513a17b89c59fc5d5a3f98f4e80522f0f",
      sourceArtifactSha256:
        "9bb12049766577a7b39d426cb1afdc1886c6f7c6528245d2a15a08f0c741a4ec",
      revision: 3,
    });
    assert.equal(
      REVIEWED_TOKEN_CATALOG_GENERATED_ENTRIES.every(
        (entry) => !("logoURI" in entry) && !("extensions" in entry),
      ),
      true,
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
