import assert from "node:assert/strict";
import test from "node:test";

import { matchAddressQrChain, parseAddressQr } from "./addressQr";

const address = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";

test("accepts only bare checksum-able addresses and exact EIP-155 address URIs", () => {
  assert.deepEqual(parseAddressQr(address), {
    kind: "address",
    address,
    format: "bare",
  });
  assert.deepEqual(parseAddressQr(`ethereum:${address}@1`), {
    kind: "address",
    address,
    chainId: "eip155:1",
    format: "ethereum-uri",
  });
  assert.deepEqual(
    parseAddressQr("0xd8da6bf26964af9d7eed9e03e53415d37aa96045"),
    { kind: "address", address, format: "bare" },
  );
  const maximumChainId = ((1n << 256n) - 1n).toString();
  assert.deepEqual(parseAddressQr(`ethereum:${address}@${maximumChainId}`), {
    kind: "address",
    address,
    chainId: `eip155:${maximumChainId}`,
    format: "ethereum-uri",
  });
});

test("returns discriminated evidence for payment requests and malformed QR payloads", () => {
  const rejections: readonly [string, string][] = [
    [`ethereum:${address}@1?value=1`, "query"],
    [`ethereum:${address}@1/transfer`, "function"],
    [`ethereum:${address}@01`, "malformed-chain"],
    [`ethereum:${address}@0`, "malformed-chain"],
    [`ethereum:${address}@${1n << 256n}`, "malformed-chain"],
    ["ethereum:0xnot-an-address@1", "malformed-address"],
    [`ethereum:${address}`, "payment-request"],
    [`ethereum:${address}@1${"0".repeat(130)}`, "oversize"],
    ["wc:pairing", "unsupported"],
    ["bitcoin:address", "payment-request"],
    ["0x0000000000000000000000000000000000000000", "zero-address"],
    ["0xnot-an-address", "malformed-address"],
  ];
  for (const [payload, reason] of rejections) {
    assert.deepEqual(parseAddressQr(payload), { kind: "rejected", reason });
  }
});

test("a QR chain is evidence, never implicit sending authority", () => {
  const parsed = parseAddressQr(`ethereum:${address}@10`);
  if (parsed.kind !== "address") assert.fail("expected address");
  assert.deepEqual(matchAddressQrChain(parsed, "eip155:1"), {
    kind: "chain-mismatch",
    expectedChainId: "eip155:1",
    scannedChainId: "eip155:10",
  });
  assert.deepEqual(matchAddressQrChain(parsed, "eip155:10"), {
    kind: "matched",
    value: parsed,
  });
});
