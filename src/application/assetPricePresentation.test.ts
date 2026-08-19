import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  convertUsdMicrosToNativeBaseUnits,
  createAssetPricePresentation,
  createNativeAssetPricePresentation,
  formatBasisPoints,
  formatUsdMicros,
} from "./assetPricePresentation";

describe("asset price presentation", () => {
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
    const value = createNativeAssetPricePresentation({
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
      createNativeAssetPricePresentation({
        balanceBaseUnits: -1n,
        decimals: 18,
        currentPriceUsdMicros: 1n,
        previousPriceUsdMicros: null,
      }),
    );
    assert.throws(() =>
      createNativeAssetPricePresentation({
        balanceBaseUnits: 1n,
        decimals: 256,
        currentPriceUsdMicros: 1n,
        previousPriceUsdMicros: null,
      }),
    );
    assert.throws(() =>
      createNativeAssetPricePresentation({
        balanceBaseUnits: 1n,
        decimals: 18,
        currentPriceUsdMicros: 0n,
        previousPriceUsdMicros: null,
      }),
    );
  });
});
