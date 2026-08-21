import assert from "node:assert/strict";
import test from "node:test";

import { createEip7702ClearanceEvidence } from "./eip7702Clearance";

const shared = {
  transactionHash: `0x${"11".repeat(32)}`,
  blockNumber: "0x10",
  blockHash: `0x${"22".repeat(32)}`,
};

test("keeps failed receipt and cleared delegation as separate facts", () => {
  assert.deepEqual(
    createEip7702ClearanceEvidence({
      ...shared,
      receiptStatus: "0x0",
      authorityCode: "0x",
    }),
    {
      receipt: "failed",
      clearance: "cleared",
      ...shared,
      observedCodeHash:
        "0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470",
    },
  );
});

test("never infers clearance from a successful receipt", () => {
  const result = createEip7702ClearanceEvidence({
    ...shared,
    receiptStatus: "0x1",
    authorityCode: `0xef0100${"33".repeat(20)}`,
  });
  assert.equal(result.receipt, "successful");
  assert.equal(result.clearance, "not-cleared");
});
