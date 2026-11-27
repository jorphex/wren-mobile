import assert from "node:assert/strict";
import test from "node:test";

import {
  decodeNativeSigningProfile,
  publishNativeSigningProfiles,
} from "./chainSigningProfiles";
import { isSendSupportedChain, parseSendRouteAsset } from "./sendRouteAsset";

const token = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";

test("parses only native or exact canonical ERC-20 route identity", () => {
  assert.deepEqual(
    parseSendRouteAsset({
      asset: "native",
      chainId: "eip155:8453",
      contractAddress: undefined,
    }),
    { kind: "native", chainId: "eip155:8453" },
  );
  assert.deepEqual(
    parseSendRouteAsset({
      asset: undefined,
      chainId: undefined,
      contractAddress: undefined,
    }),
    { kind: "native" },
  );
  assert.deepEqual(
    parseSendRouteAsset({
      asset: "erc20",
      chainId: "eip155:1",
      contractAddress: token,
    }),
    { kind: "erc20", chainId: "eip155:1", contractAddress: token },
  );
});

test("advertises only chains supported by both native transfer boundaries", () => {
  assert.equal(isSendSupportedChain("eip155:1"), true);
  assert.equal(isSendSupportedChain("eip155:11155111"), true);
  assert.equal(isSendSupportedChain("eip155:8453"), true);
  assert.equal(isSendSupportedChain("eip155:56", "erc20"), true);
  assert.equal(isSendSupportedChain("eip155:43114"), false);
  assert.equal(isSendSupportedChain("eip155:747474"), false);
  assert.equal(isSendSupportedChain("eip155:123456789"), false);
});

test("offers token Send for a profile that grants only ERC-20 transfers", () => {
  const id = "eip155:90000001";
  try {
    publishNativeSigningProfiles([
      decodeNativeSigningProfile({
        id,
        name: "Test Network",
        symbol: "TETH",
        testnet: true,
        feeModel: "eip1559",
        referenceBlock: "0x0",
        referenceHash: `0x${"a".repeat(64)}`,
        operations: ["erc20-transfer"],
        signingProfileHash: `0x${"b".repeat(64)}`,
        revision: 1,
      }),
    ]);
    assert.equal(isSendSupportedChain(id, "erc20"), true);
    assert.equal(isSendSupportedChain(id), false);
  } finally {
    publishNativeSigningProfiles([]);
  }
});

test("rejects malformed, noncanonical, zero, and partial ERC-20 routes", () => {
  for (const input of [
    { asset: "erc20", chainId: "garbage", contractAddress: token },
    {
      asset: "erc20",
      chainId: "eip155:1",
      contractAddress: `0x${"g".repeat(40)}`,
    },
    {
      asset: "erc20",
      chainId: "eip155:1",
      contractAddress: token.toLowerCase(),
    },
    {
      asset: "erc20",
      chainId: "eip155:1",
      contractAddress: `0x${"0".repeat(40)}`,
    },
    { asset: "erc20", chainId: "eip155:1", contractAddress: undefined },
    { asset: "native", chainId: undefined, contractAddress: undefined },
    { asset: "native", chainId: "garbage", contractAddress: undefined },
    { asset: ["erc20"], chainId: undefined, contractAddress: undefined },
    { asset: ["erc20"], chainId: ["eip155:1"], contractAddress: [token] },
  ]) {
    assert.deepEqual(parseSendRouteAsset(input), { kind: "invalid" });
  }
});
