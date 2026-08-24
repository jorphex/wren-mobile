import assert from "node:assert/strict";
import test from "node:test";

import {
  createReceiveAddressUri,
  createReceivePaymentUri,
  parseNativeReceiveAmount,
} from "./receiveEip681";

test("creates a chain-neutral address URI without inventing a network", () => {
  assert.equal(
    createReceiveAddressUri("0x000000000000000000000000000000000000dead"),
    "ethereum:0x000000000000000000000000000000000000dEaD",
  );
  assert.throws(() => createReceiveAddressUri("0x1234"));
});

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

test("parses optional native amounts without floating-point arithmetic", () => {
  assert.equal(parseNativeReceiveAmount("", 18), undefined);
  assert.equal(
    parseNativeReceiveAmount("1.000000000000000001", 18),
    1000000000000000001n,
  );
  assert.equal(parseNativeReceiveAmount("42", 6), 42000000n);
  assert.equal(
    createReceivePaymentUri(
      "0x000000000000000000000000000000000000dead",
      "eip155:1",
      parseNativeReceiveAmount("1.25", 18),
    ),
    "ethereum:0x000000000000000000000000000000000000dEaD@1?value=1250000000000000000",
  );
});

test("rejects malformed, imprecise, and out-of-range native amount input", () => {
  for (const value of [
    " 1",
    "1 ",
    ".1",
    "1.",
    "01",
    "1e3",
    "-1",
    "1.0000001",
  ]) {
    assert.throws(() => parseNativeReceiveAmount(value, 6));
  }
  assert.throws(() => parseNativeReceiveAmount("1", -1));
  assert.throws(() =>
    parseNativeReceiveAmount(
      "115792089237316195423570985008687907853269984665640564039457584007913129639936",
      0,
    ),
  );
  assert.throws(() =>
    createReceivePaymentUri(
      "0x000000000000000000000000000000000000dead",
      "eip155:1",
      -1n,
    ),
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
