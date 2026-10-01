import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { assertIncomingErc20LogsWithinRange } from "./incomingErc20Activity";

describe("incoming ERC-20 Activity boundary", () => {
  test("rejects provider log blocks outside the exact requested safe range", () => {
    assert.doesNotThrow(() =>
      assertIncomingErc20LogsWithinRange(
        [{ blockNumber: 10n }, { blockNumber: 12n }],
        10n,
        12n,
      ),
    );
    assert.throws(
      () => assertIncomingErc20LogsWithinRange([{ blockNumber: 9n }], 10n, 12n),
      /outside the requested range/u,
    );
    assert.throws(
      () =>
        assertIncomingErc20LogsWithinRange([{ blockNumber: 13n }], 10n, 12n),
      /outside the requested range/u,
    );
  });
});
