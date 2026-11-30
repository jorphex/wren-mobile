import assert from "node:assert/strict";
import test from "node:test";

import { id, toBeHex, toQuantity } from "ethers";

import { readReceiptBalanceChanges } from "./rpcEvidence";
import type { TransactionReceiptEvidence } from "./transactionActivity";

const signer = `0x${"11".repeat(20)}`;
const router = `0x${"22".repeat(20)}`;
const token = `0x${"33".repeat(20)}`;
const wrapper = "0x4200000000000000000000000000000000000006";
const nativeEventEmitter = "0xfffffffffffffffffffffffffffffffffffffffe";
const receipt: TransactionReceiptEvidence = {
  status: 1,
  blockHash: `0x${"44".repeat(32)}`,
  blockNumber: "0x1",
  transactionHash: `0x${"55".repeat(32)}`,
};
const activity = {
  chainId: "eip155:8453" as const,
  kind: "contract-call" as const,
  from: signer,
  to: wrapper,
  valueBaseUnits: 0n,
  calldata: "0x",
  nitro: false,
};
const topic = (address: string) => `0x${address.slice(2).padStart(64, "0")}`;

function log(
  address: string,
  signature: string,
  addresses: string[],
  amount: bigint,
  index = 0,
) {
  return {
    ...receipt,
    address,
    logIndex: toQuantity(index),
    topics: [id(signature), ...addresses.map(topic)],
    data: toBeHex(amount, 32),
  };
}

test("a direct WETH9 receipt shows both sides and never counts the native leg twice", () => {
  for (const [signature, value, delta, calldata] of [
    ["Deposit", 10n, 10n, "0x"],
    ["Deposit", 10n, 10n, "0xd0e30db0"],
    ["Withdrawal", 0n, -10n, `0x2e1a7d4d${toBeHex(10n, 32).slice(2)}`],
  ] as const) {
    const event = log(wrapper, `${signature}(address,uint256)`, [signer], 10n);
    const native = log(
      nativeEventEmitter,
      "Transfer(address,address,uint256)",
      delta > 0n ? [signer, wrapper] : [wrapper, signer],
      10n,
      1,
    );
    const expected = {
      tokens: [{ token: wrapper, delta: delta.toString() }],
      nativeDelta: (-delta).toString(),
    };
    const tx = { ...activity, valueBaseUnits: value, calldata };
    assert.deepEqual(
      readReceiptBalanceChanges({ logs: [event] }, receipt, tx),
      expected,
    );
    assert.deepEqual(
      readReceiptBalanceChanges({ logs: [native, event] }, receipt, tx),
      expected,
    );
    assert.deepEqual(
      readReceiptBalanceChanges({ logs: [event] }, receipt, {
        ...tx,
        chainId: "eip155:10",
      }),
      { tokens: [] },
    );
    assert.deepEqual(
      readReceiptBalanceChanges(
        { logs: [{ ...event, blockNumber: "0x2" }] },
        receipt,
        tx,
      ),
      { tokens: [] },
    );
  }
});

test("WETH receipt events must agree with the signed method and amount", () => {
  const withdrawal = log(wrapper, "Withdrawal(address,uint256)", [signer], 10n);
  const approve = `0x095ea7b3${topic(router).slice(2)}${toBeHex(10n, 32).slice(2)}`;
  for (const calldata of [approve, `0x2e1a7d4d${toBeHex(9n, 32).slice(2)}`]) {
    assert.deepEqual(
      readReceiptBalanceChanges({ logs: [withdrawal] }, receipt, {
        ...activity,
        calldata,
      }),
      { tokens: [] },
    );
  }
  const deposit = log(wrapper, "Deposit(address,uint256)", [signer], 10n);
  assert.deepEqual(
    readReceiptBalanceChanges({ logs: [deposit] }, receipt, {
      ...activity,
      calldata: approve,
      valueBaseUnits: 10n,
    }),
    { tokens: [] },
  );
});

test("a native transfer that used intrinsic gas has a known debit even with a padded gas limit", () => {
  const tx = {
    ...activity,
    kind: "native-transfer" as const,
    to: router,
    valueBaseUnits: 10n,
  };
  assert.deepEqual(
    readReceiptBalanceChanges(
      { logs: [], gasUsed: toQuantity(21_000) },
      receipt,
      tx,
    ),
    {
      tokens: [],
      nativeDelta: "-10",
    },
  );
  assert.deepEqual(
    readReceiptBalanceChanges(
      { logs: [], gasUsed: toQuantity(23_000) },
      receipt,
      tx,
    ),
    {
      tokens: [],
    },
  );
});

test("only validated Nitro L1 posting gas is subtracted from receipt gas", () => {
  const tx = {
    ...activity,
    chainId: "eip155:42161" as const,
    kind: "native-transfer" as const,
    to: router,
    valueBaseUnits: 10n,
    nitro: true,
  };
  const gasUsed = toQuantity(22_402);
  const gasUsedForL1 = toQuantity(1_402);
  assert.deepEqual(
    readReceiptBalanceChanges({ logs: [], gasUsed, gasUsedForL1 }, receipt, tx),
    {
      tokens: [],
      nativeDelta: "-10",
    },
  );
  for (const gas of [
    { gasUsed },
    { gasUsed, gasUsedForL1: "0x00" },
    { gasUsed, gasUsedForL1: toQuantity(23_000) },
    { gasUsed: toQuantity(21_000) },
  ]) {
    assert.deepEqual(
      readReceiptBalanceChanges({ logs: [], ...gas }, receipt, tx),
      { tokens: [] },
    );
  }
  assert.deepEqual(
    readReceiptBalanceChanges({ logs: [], gasUsed, gasUsedForL1 }, receipt, {
      ...tx,
      nitro: false,
    }),
    { tokens: [] },
  );
});

test("generic receipts show token and native changes only where receipt events support them", () => {
  const transfer = "Transfer(address,address,uint256)";
  const debit = log(token, transfer, [signer, router], 20n);
  const credit = log(nativeEventEmitter, transfer, [router, signer], 5n, 1);
  const tx = { ...activity, to: router };
  const tokens = [{ token, delta: "-20" }];
  assert.deepEqual(
    readReceiptBalanceChanges({ logs: [debit, credit] }, receipt, tx),
    { tokens, nativeDelta: "5" },
  );
  assert.deepEqual(readReceiptBalanceChanges({ logs: [debit] }, receipt, tx), {
    tokens,
  });
  assert.equal(
    readReceiptBalanceChanges({ logs: [debit, debit] }, receipt, tx),
    undefined,
  );
  assert.equal(
    readReceiptBalanceChanges(
      { logs: [debit, credit] },
      { ...receipt, status: 0 },
      tx,
    ),
    undefined,
  );
});
