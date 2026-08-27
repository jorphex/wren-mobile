import assert from "node:assert/strict";
import test from "node:test";

import { matchAddressQrChain, parseAddressQr } from "./addressQr";
import {
  createReceiveAddressUri,
  createReceivePaymentUri,
} from "./receiveEip681";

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
  assert.deepEqual(parseAddressQr(`ethereum:${address}`), {
    kind: "address",
    address,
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

test("admits only Wren's exact native value request when native Send opts in", () => {
  assert.deepEqual(
    parseAddressQr(`ethereum:${address}@8453?value=0`, "native-payment"),
    {
      kind: "address",
      address,
      chainId: "eip155:8453",
      nativeValueBaseUnits: 0n,
      format: "ethereum-uri",
    },
  );
  assert.deepEqual(
    parseAddressQr(
      `ethereum:${address}@1?value=1250000000000000000`,
      "native-payment",
    ),
    {
      kind: "address",
      address,
      chainId: "eip155:1",
      nativeValueBaseUnits: 1_250_000_000_000_000_000n,
      format: "ethereum-uri",
    },
  );
  assert.deepEqual(parseAddressQr(`ethereum:${address}@1?value=1`), {
    kind: "rejected",
    reason: "payment-request",
  });
});

test("round-trips both QR forms emitted by Wren Receive", () => {
  assert.deepEqual(parseAddressQr(createReceiveAddressUri(address)), {
    kind: "address",
    address,
    format: "ethereum-uri",
  });
  assert.deepEqual(
    parseAddressQr(
      createReceivePaymentUri(address, "eip155:8453", 1_000_000n),
      "native-payment",
    ),
    {
      kind: "address",
      address,
      chainId: "eip155:8453",
      nativeValueBaseUnits: 1_000_000n,
      format: "ethereum-uri",
    },
  );

  const maximumUint256 = (1n << 256n) - 1n;
  const maximumWrenRequest = createReceivePaymentUri(
    address,
    `eip155:${maximumUint256}`,
    maximumUint256,
  );
  assert.equal(maximumWrenRequest.length, 215);
  assert.deepEqual(parseAddressQr(maximumWrenRequest, "native-payment"), {
    kind: "address",
    address,
    chainId: `eip155:${maximumUint256}`,
    nativeValueBaseUnits: maximumUint256,
    format: "ethereum-uri",
  });
});

test("returns discriminated evidence for wider payment requests and malformed QR payloads", () => {
  const rejections: readonly [string, string][] = [
    [`ethereum:${address}@1?value=1&gas=2`, "query"],
    [`ethereum:${address}@1?gas=2`, "query"],
    [`ethereum:${address}?value=1`, "payment-request"],
    [`ethereum:${address}@1/transfer`, "function"],
    [`ethereum:${address}@01`, "malformed-chain"],
    [`ethereum:${address}@0`, "malformed-chain"],
    [`ethereum:${address}@${1n << 256n}`, "malformed-chain"],
    ["ethereum:0xnot-an-address@1", "malformed-address"],
    [`ethereum:${address}@1${"0".repeat(220)}`, "oversize"],
    ["wc:pairing", "unsupported"],
    ["bitcoin:address", "payment-request"],
    ["0x0000000000000000000000000000000000000000", "zero-address"],
    ["0xnot-an-address", "malformed-address"],
  ];
  for (const [payload, reason] of rejections) {
    assert.deepEqual(parseAddressQr(payload), { kind: "rejected", reason });
  }
  assert.deepEqual(
    parseAddressQr(
      `ethereum:${address}@1?value=${((1n << 256n) - 1n).toString()}`,
      "native-payment",
    ),
    {
      kind: "address",
      address,
      chainId: "eip155:1",
      nativeValueBaseUnits: (1n << 256n) - 1n,
      format: "ethereum-uri",
    },
  );
  assert.deepEqual(
    parseAddressQr(
      `ethereum:${address}@1?value=${(1n << 256n).toString()}`,
      "native-payment",
    ),
    { kind: "rejected", reason: "query" },
  );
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
