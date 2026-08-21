import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  REVIEWED_TOKEN_CATALOG_GENERATED_ENTRIES,
  REVIEWED_TOKEN_CATALOG_GENERATED_SOURCES,
} from "./reviewedTokenCatalog.generated";
import {
  findReviewedTokenCatalogEntry,
  assertReviewedTokenCatalogCapacity,
  REVIEWED_TOKEN_CATALOG_PROVENANCE,
  REVIEWED_TOKEN_CATALOG_REVISION,
  REVIEWED_TOKEN_CATALOG_EXCLUSIONS,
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
    assert.equal(REVIEWED_TOKEN_CATALOG_REVISION, 4);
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

  it("pins source provenance, normalised digest, and conservative bounds", () => {
    assert.equal(
      REVIEWED_TOKEN_CATALOG_PROVENANCE.source,
      "uniswap-default-token-list-e63761b2-reviewed-multichain-subset",
    );
    assert.equal(REVIEWED_TOKEN_CATALOG_PROVENANCE.revision, 4);
    assert.equal(
      REVIEWED_TOKEN_CATALOG_PROVENANCE.normalizedSha256,
      "c1a912b2b00617c93043072ee39ea83440afa63e4897e8d08eab353733ac7c93",
    );
    assert.deepEqual(
      REVIEWED_TOKEN_CATALOG_GENERATED_SOURCES.map(
        ({ id, locator, sourceArtifactSha256 }) => [
          id,
          locator,
          sourceArtifactSha256,
        ],
      ),
      [
        [
          "mainnet",
          "https://github.com/Uniswap/default-token-list/blob/e63761b2f72f8964e6b9e075f3e3a52ef05b49db/src/tokens/mainnet.json",
          "9bb12049766577a7b39d426cb1afdc1886c6f7c6528245d2a15a08f0c741a4ec",
        ],
        [
          "optimism",
          "https://github.com/Uniswap/default-token-list/blob/e63761b2f72f8964e6b9e075f3e3a52ef05b49db/src/tokens/optimism.json",
          "8f83c6126c707eecd8b9c676721d896d1b63382a252a4d448028bee57008140a",
        ],
        [
          "arbitrum",
          "https://github.com/Uniswap/default-token-list/blob/e63761b2f72f8964e6b9e075f3e3a52ef05b49db/src/tokens/arbitrum.json",
          "60474e1aa2d5e8dc8995f3ab9a0f05e59302f07867ba41d52a1e618c22faad5b",
        ],
        [
          "base",
          "https://github.com/Uniswap/default-token-list/blob/e63761b2f72f8964e6b9e075f3e3a52ef05b49db/src/tokens/base.json",
          "ee11b252d8bdc662a12ceb1ab6b278e69fdfef72c9828cf342469f5229957a96",
        ],
        [
          "polygon",
          "https://github.com/Uniswap/default-token-list/blob/e63761b2f72f8964e6b9e075f3e3a52ef05b49db/src/tokens/polygon.json",
          "433608619f8c1d85ec584b033d8a5aa7cd791379acdc760be3842f5343763f42",
        ],
      ],
    );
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

  it("does not claim discovery on unpinned chains", () => {
    assert.deepEqual(reviewedTokenCatalogForChain("eip155:100"), []);
    assert.deepEqual(reviewedTokenCatalogForChain("eip155:747474"), []);
    assert.deepEqual(reviewedTokenCatalogForChain("eip155:11155111"), []);
    assert.deepEqual(REVIEWED_TOKEN_CATALOG_EXCLUSIONS, {
      katana: "no-pinned-reviewed-token-source",
      testnets: "manual-token-only",
    });
    assert.equal(
      findReviewedTokenCatalogEntry(
        "eip155:1",
        "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",
      )?.definition.symbol,
      "USDC",
    );
  });
});
