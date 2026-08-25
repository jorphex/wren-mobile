import assert from "node:assert/strict";
import test from "node:test";

import {
  isSendSupportedChain,
  parseSendRouteAsset,
  SEND_SUPPORTED_CHAIN_IDS,
} from "./sendRouteAsset";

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
  assert.deepEqual(SEND_SUPPORTED_CHAIN_IDS, [
    "eip155:1",
    "eip155:11155111",
    "eip155:8453",
  ]);
  assert.equal(isSendSupportedChain("eip155:1"), true);
  assert.equal(isSendSupportedChain("eip155:8453"), true);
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
