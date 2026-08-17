import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { decodeWatchOnlyAccountRow } from "./watchOnlyAccounts";

describe("persisted watch-only accounts", () => {
  test("revalidates public state read from SQLite", () => {
    assert.deepEqual(
      decodeWatchOnlyAccountRow({
        id: "watch:0x000000000000000000000000000000000000dead",
        type: "watch",
        address: "0x000000000000000000000000000000000000dEaD",
      }),
      {
        id: "watch:0x000000000000000000000000000000000000dead",
        type: "watch",
        address: "0x000000000000000000000000000000000000dEaD",
      },
    );
  });

  test("rejects type and identity corruption", () => {
    assert.throws(() =>
      decodeWatchOnlyAccountRow({
        id: "watch:0x000000000000000000000000000000000000dead",
        type: "seed",
        address: "0x000000000000000000000000000000000000dEaD",
      }),
    );
    assert.throws(() =>
      decodeWatchOnlyAccountRow({
        id: "watch:0x0000000000000000000000000000000000000000",
        type: "watch",
        address: "0x000000000000000000000000000000000000dEaD",
      }),
    );
  });
});
