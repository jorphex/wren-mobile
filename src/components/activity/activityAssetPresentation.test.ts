import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { activityTokenAmountLabel } from "./activityAssetPresentation";

const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";

test("Activity labels zero and nonzero Base USDC as token amounts", () => {
  assert.equal(
    activityTokenAmountLabel({
      amountBaseUnits: 0n,
      chainId: "eip155:8453",
      contractAddress: BASE_USDC,
    }),
    "0 USDC",
  );
  assert.equal(
    activityTokenAmountLabel({
      amountBaseUnits: 1n,
      chainId: "eip155:8453",
      contractAddress: BASE_USDC,
    }),
    "0.000001 USDC",
  );
});

test("an unknown token remains token-denominated instead of becoming native value", () => {
  assert.equal(
    activityTokenAmountLabel({
      amountBaseUnits: 0n,
      chainId: "eip155:8453",
      contractAddress: "0x1111111111111111111111111111111111111111",
    }),
    "0 token base units",
  );
});

test("token transaction details present token amount instead of primary native value", () => {
  const source = readFileSync(
    "src/components/activity/ActivityDetailScreen.tsx",
    "utf8",
  );
  assert.match(source, /local\.erc20 \? \([\s\S]*label="Amount"/u);
  assert.doesNotMatch(source, /label="Native value"/u);
  assert.match(source, /label="Raw native value"/u);
});
