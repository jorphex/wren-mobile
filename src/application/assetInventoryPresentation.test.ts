import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  assetInventoryResultStatus,
  filterAssetInventorySections,
  sortAssetInventoryRows,
} from "./assetInventoryPresentation";

const sections = Object.freeze([
  Object.freeze({
    key: "eip155:1",
    title: "Ethereum",
    data: Object.freeze([
      Object.freeze({
        key: "eip155:1/native",
        searchTerms: Object.freeze(["Ethereum", "ETH"]),
      }),
      Object.freeze({
        key: "eip155:1/erc20:0x1111111111111111111111111111111111111111",
        searchTerms: Object.freeze([
          "USD Coin",
          "USDC",
          "Ethereum",
          "0x1111111111111111111111111111111111111111",
        ]),
      }),
    ]),
  }),
  Object.freeze({
    key: "eip155:8453",
    title: "Base",
    data: Object.freeze([
      Object.freeze({
        key: "eip155:8453/native",
        searchTerms: Object.freeze(["Ether", "ETH", "Base"]),
      }),
    ]),
  }),
]);

describe("asset inventory presentation", () => {
  test("matches local terms case-insensitively and retains canonical keys", () => {
    const filtered = filterAssetInventorySections(sections, " usDc ");
    assert.deepEqual(
      filtered.map((section) => [
        section.key,
        section.data.map((item) => item.key),
      ]),
      [
        [
          "eip155:1",
          ["eip155:1/erc20:0x1111111111111111111111111111111111111111"],
        ],
      ],
    );
  });

  test("supports network and contract searches and omits empty sections", () => {
    assert.deepEqual(
      filterAssetInventorySections(sections, "base").map(
        (section) => section.key,
      ),
      ["eip155:8453"],
    );
    assert.equal(
      filterAssetInventorySections(sections, "0x111111")[0]?.data[0]?.key,
      "eip155:1/erc20:0x1111111111111111111111111111111111111111",
    );
    assert.deepEqual(filterAssetInventorySections(sections, "missing"), []);
  });

  test("does not rebuild an unfiltered inventory and reports polite counts", () => {
    assert.equal(filterAssetInventorySections(sections, "  "), sections);
    assert.equal(assetInventoryResultStatus(3, 3, ""), "3 assets");
    assert.equal(assetInventoryResultStatus(1, 3, "eth"), "1 asset");
    assert.equal(assetInventoryResultStatus(0, 3, "nope"), "0 assets");
    assert.equal(assetInventoryResultStatus(1, 3, "usd", "token"), "1 token");
    assert.equal(assetInventoryResultStatus(0, 3, "nope", "token"), "0 tokens");
  });

  test("sorts flat cross-network rows by USD value, amount, then identity", () => {
    const rows = Object.freeze([
      Object.freeze({
        key: "eip155:1/erc20:b",
        searchTerms: Object.freeze(["B"]),
        balanceBaseUnits: 2_000_000n,
        decimals: 6,
        totalUsdMicros: undefined,
      }),
      Object.freeze({
        key: "eip155:8453/native",
        searchTerms: Object.freeze(["Base"]),
        balanceBaseUnits: 1n,
        decimals: 18,
        totalUsdMicros: 5_000_000n,
      }),
      Object.freeze({
        key: "eip155:1/native",
        searchTerms: Object.freeze(["Ethereum"]),
        balanceBaseUnits: undefined,
        decimals: 18,
        totalUsdMicros: 7_000_000n,
      }),
      Object.freeze({
        key: "eip155:1/erc20:a",
        searchTerms: Object.freeze(["A"]),
        balanceBaseUnits: 2n,
        decimals: 0,
        totalUsdMicros: undefined,
      }),
    ]);

    assert.deepEqual(
      sortAssetInventoryRows(rows).map((row) => row.key),
      [
        "eip155:1/native",
        "eip155:8453/native",
        "eip155:1/erc20:a",
        "eip155:1/erc20:b",
      ],
    );
    assert.equal(rows[0]?.key, "eip155:1/erc20:b");
  });

  test("uses canonical identity for an exact value and amount tie", () => {
    const rows = [
      {
        key: "z",
        searchTerms: ["z"],
        balanceBaseUnits: 1n,
        decimals: 18,
        totalUsdMicros: 1n,
      },
      {
        key: "a",
        searchTerms: ["a"],
        balanceBaseUnits: 1n,
        decimals: 18,
        totalUsdMicros: 1n,
      },
    ] as const;
    assert.deepEqual(
      sortAssetInventoryRows(rows).map((row) => row.key),
      ["a", "z"],
    );
  });
});
