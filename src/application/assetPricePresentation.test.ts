import assert from "node:assert/strict";
import { describe, test } from "node:test";

import type { ObservedAssetPrice } from "./assetPortfolioPriceBatches";

import {
  convertUsdMicrosToNativeBaseUnits,
  createAssetPricePresentation,
  formatBasisPoints,
  formatUsdMicros,
  indexAssetPortfolioPrices,
} from "./assetPricePresentation";

describe("asset price presentation", () => {
  test("indexes a native fallback unless the same network has observed native evidence", () => {
    const mainnet = "eip155:1";
    const base = "eip155:8453";
    const mainnetFallback = {
      assetId: `${mainnet}/native`,
      kind: "native",
      phase: "missing",
    } as const;
    const mainnetObserved = {
      ...mainnetFallback,
      phase: "priced",
      currentUsdMicrodollars: 1_000_000_000n,
      previousUsdMicrodollars: null,
    } as const;
    const baseFallback = { ...mainnetFallback, assetId: `${base}/native` };
    const observedNative = (entry: ObservedAssetPrice["entry"]) => ({
      assetId: entry.assetId,
      kind: entry.kind,
      phase: "observed" as const,
      entry,
      observedAtMs: 100,
    });
    const pending = `${mainnet}/erc20:0x0000000000000000000000000000000000000001`;
    const counts = { completedBatches: 1, failedBatches: 0 };
    const entries = indexAssetPortfolioPrices([
      {
        ...counts,
        chainId: mainnet,
        nativeQuote: observedNative(mainnetFallback),
        assets: [
          observedNative(mainnetObserved),
          { assetId: pending, kind: "erc20", phase: "pending" },
        ],
      },
      {
        ...counts,
        chainId: base,
        nativeQuote: observedNative(baseFallback),
        assets: [],
      },
    ]);

    assert.deepEqual(
      [...(entries.get(mainnet) ?? [])],
      [[mainnetObserved.assetId, mainnetObserved]],
    );
    assert.deepEqual(
      [...(entries.get(base) ?? [])],
      [[baseFallback.assetId, baseFallback]],
    );
  });

  test("formats USD, signed changes, grouping, and sub-cent prices", () => {
    assert.equal(formatUsdMicros(1_234_567_890n), "$1,234.57");
    assert.equal(formatUsdMicros(12_340n, { lessThanCent: true }), "$0.01");
    assert.equal(formatUsdMicros(9_999n, { lessThanCent: true }), "<$0.01");
    assert.equal(formatUsdMicros(1_250_000n, { signed: true }), "+$1.25");
    assert.equal(formatUsdMicros(-1_250_000n, { signed: true }), "−$1.25");
    assert.equal(formatBasisPoints(125n), "+1.25%");
    assert.equal(formatBasisPoints(-8n), "−0.08%");
  });

  test("derives exact holding value and 24-hour quote movement", () => {
    const value = createAssetPricePresentation({
      balanceBaseUnits: 2_500_000_000_000_000_000n,
      decimals: 18,
      currentPriceUsdMicros: 4_000_000_000n,
      previousPriceUsdMicros: 3_800_000_000n,
    });
    assert.deepEqual(value, {
      unitPrice: "$4,000.00",
      changePercent: "+5.26%",
      changeValue: "+$500.00",
      holdingValue: "$10,000.00",
      totalUsdMicros: 10_000_000_000n,
      changeUsdMicros: 500_000_000n,
      changeBasisPoints: 526n,
    });
    assert.ok(Object.isFrozen(value));
  });

  test("keeps missing historical evidence unavailable without inventing zero", () => {
    const value = createAssetPricePresentation({
      balanceBaseUnits: 1n,
      decimals: 0,
      currentPriceUsdMicros: 500_000n,
      previousPriceUsdMicros: null,
    });
    assert.equal(value.changePercent, "—%");
    assert.equal(value.changeValue, "$ —");
    assert.equal(value.holdingValue, "$0.50");
  });

  test("converts a complete USD total to an exact rounded native equivalent", () => {
    assert.equal(
      convertUsdMicrosToNativeBaseUnits({
        totalUsdMicros: 10_000_000_000n,
        nativePriceUsdMicros: 4_000_000_000n,
        nativeDecimals: 18,
      }),
      2_500_000_000_000_000_000n,
    );
    assert.equal(
      convertUsdMicrosToNativeBaseUnits({
        totalUsdMicros: 1n,
        nativePriceUsdMicros: 3n,
        nativeDecimals: 0,
      }),
      0n,
    );
    assert.throws(() =>
      convertUsdMicrosToNativeBaseUnits({
        totalUsdMicros: -1n,
        nativePriceUsdMicros: 1n,
        nativeDecimals: 18,
      }),
    );
  });

  test("rejects invalid prices, balances, and decimal bounds", () => {
    assert.throws(() =>
      createAssetPricePresentation({
        balanceBaseUnits: -1n,
        decimals: 18,
        currentPriceUsdMicros: 1n,
        previousPriceUsdMicros: null,
      }),
    );
    assert.throws(() =>
      createAssetPricePresentation({
        balanceBaseUnits: 1n,
        decimals: 256,
        currentPriceUsdMicros: 1n,
        previousPriceUsdMicros: null,
      }),
    );
    assert.throws(() =>
      createAssetPricePresentation({
        balanceBaseUnits: 1n,
        decimals: 18,
        currentPriceUsdMicros: 0n,
        previousPriceUsdMicros: null,
      }),
    );
  });
});
