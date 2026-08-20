import assert from "node:assert/strict";
import test from "node:test";

import { createReceivePaymentUri } from "./receiveEip681";

test("creates an exact chain-bound EIP-681 receive URI", () => {
  assert.equal(
    createReceivePaymentUri(
      "0x000000000000000000000000000000000000dead",
      "eip155:1",
    ),
    "ethereum:0x000000000000000000000000000000000000dEaD@1",
  );
  assert.equal(
    createReceivePaymentUri(
      "0x000000000000000000000000000000000000dEaD",
      "eip155:8453",
    ),
    "ethereum:0x000000000000000000000000000000000000dEaD@8453",
  );
});

test("rejects malformed address and noncanonical chain authority", () => {
  assert.throws(() => createReceivePaymentUri("0x1234", "eip155:1"));
  assert.throws(() =>
    createReceivePaymentUri(
      "0x000000000000000000000000000000000000dEaD",
      "eip155:01" as "eip155:01",
    ),
  );
  assert.throws(() =>
    createReceivePaymentUri(
      "0x000000000000000000000000000000000000dEaD",
      "eip155:1?value=1" as "eip155:1?value=1",
    ),
  );
});
