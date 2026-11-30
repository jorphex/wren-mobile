import assert from "node:assert/strict";
import test from "node:test";

import type { ActivityDetail } from "../../application/activityDetail";
import {
  activityAssetChangePresentation,
  activityTokenAmountLabel,
} from "./activityAssetPresentation";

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

const plainTransfer: ActivityDetail = {
  status: "confirmed",
  freshness: "fresh",
  chain: {
    id: "eip155:8453",
    name: "Base",
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    availability: "enabled",
    explorer: null,
  },
  receipt: {
    blockHash: `0x${"33".repeat(32)}`,
    blockNumber: "0x1",
    status: 1,
    confirmations: 1n,
  },
  local: {
    chainId: "eip155:8453",
    kind: "native-transfer",
    profile: "native-transfer-type2-v1",
    nativeValueBaseUnits: 10n ** 18n,
    gasLimit: 21_000n,
    from: `0x${"11".repeat(20)}`,
    to: `0x${"22".repeat(20)}`,
    erc20: null,
    nonce: 0n,
    maxFeePerGas: 2n,
    maxPriorityFeePerGas: 1n,
    maxFeeReserveBaseUnits: 42_000n,
    transactionHash: `0x${"55".repeat(32)}`,
    createdAt: 1,
    updatedAt: 2,
    calldataByteCount: 0,
    calldataSelector: null,
  },
};

test("a confirmed cancellation replaces the original transfer estimate", () => {
  const original = {
    ...plainTransfer,
    status: "submitted" as const,
    receipt: null,
  };
  const cancelled = activityAssetChangePresentation(
    original,
    undefined,
    undefined,
    {
      state: "confirmed",
      replacementKind: "cancel",
    },
  );
  assert.deepEqual(cancelled.rows, []);
  assert.match(cancelled.note ?? "", /cancellation/);
  assert.equal(
    activityAssetChangePresentation(original).rows[0]?.value,
    "−1 ETH",
  );
});

test("an observed zero change is distinct from unavailable movements", () => {
  const self = {
    ...plainTransfer,
    local: {
      ...plainTransfer.local,
      to: plainTransfer.local.from,
      gasLimit: 31_500n,
    },
  };
  const observed = activityAssetChangePresentation({
    ...self,
    balanceChanges: { tokens: [], nativeDelta: "0" },
  });
  assert.deepEqual(observed.rows, []);
  assert.equal(observed.note, "No asset balance changes observed.");
  const unavailable = activityAssetChangePresentation(self);
  assert.match(unavailable.note ?? "", /could be determined/);
});

test("gross ETH call value stays separate from observed token and ETH movements", () => {
  const tokens = [{ token: BASE_USDC, delta: "1000000" }];
  const call: ActivityDetail = {
    ...plainTransfer,
    local: {
      ...plainTransfer.local,
      kind: "contract-call",
      profile: "single-contract-call-type2-v1",
      gasLimit: 50_000n,
    },
    balanceChanges: { tokens },
  };
  const changes = activityAssetChangePresentation(call);
  assert.deepEqual(
    changes.rows.map(({ value }) => value),
    ["+1 USDC"],
  );
  assert.equal(changes.callValueBaseUnits, 10n ** 18n);
  assert.match(changes.note ?? "", /Native balance change is unavailable/);
  assert.equal(
    activityAssetChangePresentation(plainTransfer).rows[0]?.value,
    "−1 ETH",
  );
  assert.equal(
    activityAssetChangePresentation({
      ...call,
      balanceChanges: {
        tokens,
        nativeDelta: "-500000000000000000",
      },
    }).rows[0]?.value,
    "−0.5 ETH",
  );
});
