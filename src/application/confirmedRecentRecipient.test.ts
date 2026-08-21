import assert from "node:assert/strict";
import { test } from "node:test";

import { Transaction } from "ethers";

import type { TransactionOperation } from "../adapters/sqlite/transactionOperations";
import { confirmedLocalSendRecentRecipient } from "./confirmedRecentRecipient";

function operation(
  profile: TransactionOperation["profile"],
): TransactionOperation {
  const recipient = "0x00000000000000000000000000000000000000aa";
  const data =
    profile === "erc20-transfer-type2-v1"
      ? `0xa9059cbb${recipient.slice(2).padStart(64, "0")}${"1".padStart(64, "0")}`
      : "0x";
  return {
    operationId: "txop:00000000000000000000000000000001",
    profile,
    chainId: "eip155:1",
    configFingerprint: `0x${"11".repeat(32)}`,
    preflightFingerprint: `0x${"22".repeat(32)}`,
    signerId:
      "local:00000000000000000000000000000000:0x0000000000000000000000000000000000000001",
    signerAddress: "0x0000000000000000000000000000000000000001",
    unsignedTransaction: Transaction.from({
      type: 2,
      chainId: 1,
      nonce: 1,
      to:
        profile === "erc20-transfer-type2-v1"
          ? "0x00000000000000000000000000000000000000bb"
          : recipient,
      value: 0n,
      gasLimit: 21_000n,
      maxFeePerGas: 2n,
      maxPriorityFeePerGas: 1n,
      data,
      accessList: [],
    }).unsignedSerialized as TransactionOperation["unsignedTransaction"],
    state: "submitted",
    rawTransaction: null,
    hash: null,
    createdAt: 1,
    updatedAt: 1,
  };
}

test("only confirmed successful local native and ERC-20 sends can become recipients", () => {
  const observation = {
    status: "confirmed" as const,
    receiptStatus: "0x1" as const,
    confirmedAt: 10,
  };
  assert.equal(
    confirmedLocalSendRecentRecipient(
      operation("native-transfer-type2-v1"),
      observation,
    )?.address,
    "0x00000000000000000000000000000000000000AA",
  );
  assert.equal(
    confirmedLocalSendRecentRecipient(
      operation("erc20-transfer-type2-v1"),
      observation,
    )?.address,
    "0x00000000000000000000000000000000000000AA",
  );
  assert.equal(
    confirmedLocalSendRecentRecipient(
      operation("single-contract-call-type2-v1"),
      observation,
    ),
    undefined,
  );
  assert.equal(
    confirmedLocalSendRecentRecipient(operation("native-transfer-type2-v1"), {
      ...observation,
      receiptStatus: "0x0",
    } as never),
    undefined,
  );
});
