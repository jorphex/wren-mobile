import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  createWalletCallOperationRecord,
  createWalletCallReceipt,
  MAX_WALLET_CALL_RECEIPT_LOG_DATA_BYTES,
  MAX_WALLET_CALL_RECEIPT_LOGS,
  MAX_WALLET_CALL_RECEIPT_PAYLOAD_BYTES,
  walletCallOperationStatusResult,
} from "./walletCallReceipt";

const scope = {
  topic: "a".repeat(64),
  account: "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045",
  chainId: "eip155:1",
  authorityExpiresAt: 100,
};
const receipt = {
  logs: [
    {
      address: "0x000000000000000000000000000000000000dead",
      data: "0xabcd",
      topics: [`0x${"3".repeat(64)}`],
    },
  ],
  status: "0x1",
  blockHash: `0x${"1".repeat(64)}`,
  blockNumber: "0x1",
  gasUsed: "0x5208",
  transactionHash: `0x${"2".repeat(64)}`,
};

describe("wallet-call durable receipts", () => {
  test("retains exactly the EIP-5792 receipt subset for confirmed batches", () => {
    const record = createWalletCallOperationRecord({
      id: "bundle",
      ...scope,
      callCount: 1,
      status: 200,
      receipts: [receipt],
      createdAt: 1,
      updatedAt: 2,
      expiresAt: 86_401,
    });
    assert.deepEqual(walletCallOperationStatusResult(record), {
      version: "2.0.0",
      id: "bundle",
      chainId: "0x1",
      status: 200,
      atomic: false,
      receipts: [receipt],
    });
    assert.throws(() =>
      createWalletCallReceipt({
        ...receipt,
        logs: [
          {
            ...receipt.logs[0],
            address: "0x000000000000000000000000000000000000dEaD",
          },
        ],
      }),
    );
    assert.throws(() =>
      createWalletCallOperationRecord({ ...record, status: 200, receipts: [] }),
    );
    assert.throws(() =>
      createWalletCallOperationRecord({
        ...record,
        status: 500,
        receipts: [receipt],
      }),
    );
  });

  test("fails closed on malformed, over-cap, or oversized log payloads", () => {
    assert.throws(() =>
      createWalletCallReceipt({
        ...receipt,
        logs: [{ ...receipt.logs[0], topics: [`0x${"A".repeat(64)}`] }],
      }),
    );
    assert.throws(() =>
      createWalletCallReceipt({
        ...receipt,
        logs: [{ ...receipt.logs[0], data: "0x0" }],
      }),
    );
    assert.throws(() =>
      createWalletCallReceipt({
        ...receipt,
        logs: Array.from(
          { length: MAX_WALLET_CALL_RECEIPT_LOGS + 1 },
          () => receipt.logs[0],
        ),
      }),
    );
    assert.throws(() =>
      createWalletCallReceipt({
        ...receipt,
        logs: Array.from({ length: 4 }, () => ({
          ...receipt.logs[0],
          data: `0x${"00".repeat(MAX_WALLET_CALL_RECEIPT_LOG_DATA_BYTES)}`,
        })),
      }),
    );
    assert.throws(() =>
      createWalletCallOperationRecord({
        id: "bundle",
        ...scope,
        callCount: 4,
        status: 200,
        receipts: Array.from({ length: 4 }, (_, index) => ({
          ...receipt,
          transactionHash: `0x${String(index + 4).repeat(64)}`,
          logs: Array.from({ length: 17 }, () => receipt.logs[0]),
        })),
        createdAt: 1,
        updatedAt: 2,
        expiresAt: 86_401,
      }),
    );
    assert.equal(MAX_WALLET_CALL_RECEIPT_PAYLOAD_BYTES, 65_536);
  });
});
