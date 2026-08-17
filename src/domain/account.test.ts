import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { canAccountSign, createWatchOnlyAccount } from "./account";

describe("watch-only accounts", () => {
  test("normalizes a valid EVM address and derives a stable public identifier", () => {
    const account = createWatchOnlyAccount(
      " 0x000000000000000000000000000000000000dEaD ",
    );

    assert.deepEqual(account, {
      id: "watch:0x000000000000000000000000000000000000dead",
      type: "watch",
      address: "0x000000000000000000000000000000000000dEaD",
    });
    assert.equal(canAccountSign(account), false);
    assert.equal(Object.isFrozen(account), true);
  });

  test("rejects malformed addresses", () => {
    assert.throws(() => createWatchOnlyAccount("0x1234"));
    assert.throws(() => createWatchOnlyAccount("not an address"));
  });

  test("rejects a mixed-case address with an invalid checksum", () => {
    assert.throws(() =>
      createWatchOnlyAccount("0x000000000000000000000000000000000000DeaD"),
    );
  });
});
