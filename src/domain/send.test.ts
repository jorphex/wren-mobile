import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  NATIVE_SEND_VALIDATION,
  NativeSendValidationError,
  parseNativeSendAmount,
} from "./send";

describe("native send amount parsing", () => {
  test("converts decimal input to uint256 base units without floating point", () => {
    assert.equal(parseNativeSendAmount("1", 18), 1_000_000_000_000_000_000n);
    assert.equal(parseNativeSendAmount(".1", 18), 100_000_000_000_000_000n);
    assert.equal(parseNativeSendAmount("1.", 18), 1_000_000_000_000_000_000n);
    assert.equal(parseNativeSendAmount("01.2300", 6), 1_230_000n);
    assert.equal(parseNativeSendAmount("0", 0), 0n);
    assert.equal(
      parseNativeSendAmount(((1n << 256n) - 1n).toString(), 0),
      (1n << 256n) - 1n,
    );
  });

  test("rejects malformed, overprecise, oversized, and non-string amounts", () => {
    for (const [amount, decimals] of [
      ["", 18],
      [" 1", 18],
      ["1e3", 18],
      ["1.2.3", 18],
      ["0.01", 1],
      ["1", -1],
      ["1", 256],
      ["1", 1.5],
      [1, 18],
      ["1".repeat(513), 18],
      [(1n << 256n).toString(), 0],
    ] as const) {
      assert.throws(
        () => parseNativeSendAmount(amount, decimals),
        (error) =>
          error instanceof NativeSendValidationError &&
          error.code === NATIVE_SEND_VALIDATION.AmountInvalid,
      );
    }
  });
});
