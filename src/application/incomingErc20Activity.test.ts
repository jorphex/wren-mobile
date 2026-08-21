import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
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

  test("requires safe blocks, exact Transfer shape, and active cancellation", async () => {
    const source = await readFile(
      new URL("./incomingErc20Activity.ts", import.meta.url),
      "utf8",
    );
    assert.match(source, /\["safe", false\]/u);
    assert.match(source, /item\.topics\.length !== 3/u);
    assert.match(
      source,
      /address\(`0x\$\{item\.topics\[1\]\.slice\(-40\)\}`\)/u,
    );
    assert.match(source, /amountBaseUnits === 0n/u);
    assert.match(
      source,
      /entry\.blockNumber < from \|\| entry\.blockNumber > to/u,
    );
    assert.match(
      source,
      /assertIncomingErc20LogsWithinRange\(\[\{ blockNumber \}\], from, to\)/u,
    );
    const rangeValidation = source.indexOf(
      "assertIncomingErc20LogsWithinRange([{ blockNumber }], from, to)",
    );
    assert.ok(
      rangeValidation >= 0 &&
        rangeValidation <
          source.indexOf("await persist(database, scope, logs, to + 1n)"),
      "out-of-range logs must fail before persistence can advance the cursor",
    );
    assert.match(source, /signal\?\.addEventListener\("abort", abort/u);
    assert.match(source, /session\?\.close\(\)/u);
    assert.match(source, /rpc\.cancelPending\(\)/u);
    assert.match(source, /signal\?\.removeEventListener\("abort", abort\)/u);
  });
});
