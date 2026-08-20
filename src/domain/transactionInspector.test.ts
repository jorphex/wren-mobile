import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { keccak256, Transaction, Wallet } from "ethers";

import {
  inspectTransactionOperation,
  TransactionInspectorError,
  type TransactionInspectorSource,
} from "./transactionInspector";

const signer = new Wallet(
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
);
const target = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";

function source(
  profile: TransactionInspectorSource["profile"],
  state: TransactionInspectorSource["state"] = "submitted",
  data = "0x",
  value = 9n,
  gasLimit = 21_000n,
  maxFeePerGas = 2_000_000_000n,
): TransactionInspectorSource {
  const unsignedTransaction = Transaction.from({
    type: 2,
    chainId: 1,
    nonce: 7,
    to: target,
    value,
    gasLimit,
    maxFeePerGas,
    maxPriorityFeePerGas: 1_000_000_000n,
    data,
    accessList: [],
  }).unsignedSerialized as `0x02${string}`;
  if (state === "interrupted" || state === "reviewing") {
    return Object.freeze({
      operationId: `txop:${"12".repeat(16)}`,
      profile,
      chainId: "eip155:1",
      signerAddress: signer.address,
      unsignedTransaction,
      state,
      rawTransaction: null,
      hash: null,
      createdAt: 100,
      updatedAt: 101,
    });
  }
  const signed = Transaction.from(unsignedTransaction);
  signed.signature = signer.signingKey.sign(signed.unsignedHash);
  return Object.freeze({
    operationId: `txop:${"12".repeat(16)}`,
    profile,
    chainId: "eip155:1",
    signerAddress: signer.address,
    unsignedTransaction,
    state,
    rawTransaction: signed.serialized as `0x02${string}`,
    hash: keccak256(signed.serialized) as `0x${string}`,
    createdAt: 100,
    updatedAt: 101,
  });
}

function isInvalid(error: unknown): boolean {
  assert.ok(error instanceof TransactionInspectorError);
  assert.equal(error.code, "invalid-operation");
  return true;
}

describe("transaction inspector", () => {
  test("projects native and interrupted facts without serialized bytes", () => {
    const native = inspectTransactionOperation(
      source("native-transfer-type2-v1"),
    );
    assert.equal(native.kind, "native-transfer");
    assert.equal(native.nativeValueBaseUnits, 9n);
    assert.equal(native.calldataByteCount, 0);
    assert.equal(native.calldataSelector, null);
    assert.equal(native.maxFeeReserveBaseUnits, 42_000_000_000_000n);
    assert.ok(native.transactionHash);
    assert.equal("rawTransaction" in native, false);
    assert.equal("unsignedTransaction" in native, false);

    const interrupted = inspectTransactionOperation(
      source("native-transfer-type2-v1", "interrupted"),
    );
    assert.equal(interrupted.transactionHash, null);
    assert.equal(interrupted.from, signer.address);
  });

  test("projects bounded contract-call and canonical ERC-20 calldata only", () => {
    const contract = inspectTransactionOperation(
      source(
        "single-contract-call-type2-v1",
        "submitted",
        "0x12345678aabb",
        0n,
      ),
    );
    assert.equal(contract.kind, "contract-call");
    assert.equal(contract.calldataByteCount, 6);
    assert.equal(contract.calldataSelector, "0x12345678");
    assert.equal(contract.erc20, null);

    const recipient = "1111111111111111111111111111111111111111";
    const erc20 = inspectTransactionOperation(
      source(
        "erc20-transfer-type2-v1",
        "submitted",
        `0xa9059cbb${"0".repeat(24)}${recipient}${"0".repeat(63)}5`,
        0n,
      ),
    );
    assert.deepEqual(erc20.erc20, {
      tokenContract: target,
      recipient: "0x1111111111111111111111111111111111111111",
      amountBaseUnits: 5n,
    });
    assert.equal(erc20.nativeValueBaseUnits, 0n);
    assert.equal(erc20.calldataSelector, "0xa9059cbb");
  });

  test("enforces reviewed-profile and fee arithmetic bounds", () => {
    const bounded = inspectTransactionOperation(
      source(
        "native-transfer-type2-v1",
        "submitted",
        "0x",
        1n,
        12_500_000n,
        9_999_000_000_000n,
      ),
    );
    assert.equal(
      bounded.maxFeeReserveBaseUnits,
      12_500_000n * 9_999_000_000_000n,
    );
    assert.throws(
      () =>
        inspectTransactionOperation(
          source("native-transfer-type2-v1", "reviewing"),
        ),
      isInvalid,
    );
    assert.throws(
      () =>
        inspectTransactionOperation(
          source("native-transfer-type2-v1", "submitted", "0x12345678"),
        ),
      isInvalid,
    );
  });
});
