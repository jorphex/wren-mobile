import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  createContractCallPreflight,
  prepareContractCallPreflight,
} from "./contractCallPreflight";
import {
  createErc20TransferPreflightFromCompletedRail,
  decodeErc20TransferCalldata,
  encodeErc20TransferCalldata,
  validateErc20TransferPreflight,
} from "./erc20TransferPreflight";
import { createErc20TransferSigningRequest } from "./erc20TransferExecution";

const RECIPIENT = "0xd8da6bf26964af9d7eed9e03e53415d37aa96045";
const SENDER = "0x000000000000000000000000000000000000dEaD";
const TOKEN = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const HASH_A = `0x${"a".repeat(64)}`;
const HASH_B = `0x${"b".repeat(64)}`;

function input() {
  const data = encodeErc20TransferCalldata({
    recipient: RECIPIENT,
    amount: 42n,
  });
  return {
    token: {
      source: "custom" as const,
      chainId: "eip155:1" as const,
      evidenceFingerprint: HASH_B,
      updatedAtMs: 1_700_000_000_000,
      contractAddress: TOKEN,
      decimals: 6,
    },
    transfer: { recipient: RECIPIENT, amount: 42n },
    tokenBalance: { anchored: 100n, pending: 90n, after: 48n },
    rail: {
      intent: {
        identity: "local:erc20-transfer",
        fingerprint: HASH_A,
        expiresAtMs: 1_700_000_060_000,
        account: SENDER,
        chainId: "eip155:1" as const,
        call: { to: TOKEN, value: 0n, data },
      },
      signer: {
        id: `local:${"1".repeat(32)}:${SENDER.toLowerCase()}`,
        type: "seed" as const,
        address: SENDER,
        vaultId: "1".repeat(32),
        derivationPath: "m/44'/60'/0'/0/0",
      },
      chain: {
        id: "eip155:1" as const,
        name: "Mainnet" as const,
        testnet: false,
        currency: { symbol: "ETH" as const, decimals: 18 as const },
      },
      call: { to: TOKEN, value: 0n, data },
      configFingerprint: HASH_B,
      additionalFeeSemantics: "none" as const,
      anchoredBlock: { number: "0x64", hash: HASH_A, gasLimit: "0x1c9c380" },
      balances: {
        anchored: "0xde0b6b3a7640000",
        pending: "0xde0b6b3a7640000",
      },
      nonces: { anchored: "0x7", pending: "0x7" },
      code: { sender: "0x", target: "0x6000" },
      gasEstimate: "0xc350",
      fee: {
        kind: "eip1559" as const,
        nextBaseFeePerGas: "0x3b9aca00",
        maxPriorityFeePerGas: "0x3b9aca00",
        maxFeePerGas: "0x870ab1a8",
      },
      observedAtMs: 1_700_000_000_000,
      expiresAtMs: 1_700_000_060_000,
    },
  };
}

describe("ERC-20 transfer calldata", () => {
  test("encodes and strictly decodes canonical transfer(address,uint256)", () => {
    const data = encodeErc20TransferCalldata({
      recipient: RECIPIENT,
      amount: 42n,
    });
    assert.equal(
      data,
      `0xa9059cbb${"0".repeat(24)}${RECIPIENT.slice(2)}${"0".repeat(62)}2a`,
    );
    assert.deepEqual(decodeErc20TransferCalldata(data), {
      recipient: RECIPIENT,
      amount: 42n,
    });
  });

  test("accepts a zero transfer and rejects approvals, malformed words, aliases and trailing bytes", () => {
    const canonical = encodeErc20TransferCalldata({
      recipient: RECIPIENT,
      amount: 1n,
    });
    const zero = encodeErc20TransferCalldata({
      recipient: RECIPIENT,
      amount: 0n,
    });
    assert.deepEqual(decodeErc20TransferCalldata(zero), {
      recipient: RECIPIENT,
      amount: 0n,
    });
    for (const value of [
      `0x095ea7b3${canonical.slice(10)}`,
      `0xa9059cbb01${canonical.slice(12)}`,
      `${canonical}00`,
      canonical.toUpperCase(),
    ]) {
      assert.throws(() => decodeErc20TransferCalldata(value));
    }
  });

  test("binds persisted token authority and separates token amount from native fee coverage", () => {
    const raw = input();
    const completedRail = createContractCallPreflight({
      prepared: prepareContractCallPreflight(raw.rail),
      simulation: {
        blockNumber: "0x65",
        blockHash: HASH_B,
        parentHash: HASH_A,
        gasUsed: "0xc350",
        callCount: 1,
        succeeded: true,
      },
      evaluatedAtMs: 1_700_000_000_001,
    });
    const review = createErc20TransferPreflightFromCompletedRail({
      token: raw.token,
      transfer: raw.transfer,
      tokenBalance: raw.tokenBalance,
      rail: completedRail,
    });
    assert.equal(review.confirmable, false);
    assert.equal(review.tokenBalance.after, 48n);
    assert.equal(review.nativeFeeCoverage.maximumFee, review.rail.maximumFee);
    const request = createErc20TransferSigningRequest(
      review,
      `txop:${"c".repeat(32)}`,
      1_700_000_000_002,
    );
    assert.throws(
      () =>
        createErc20TransferSigningRequest(
          review,
          `txop:${"d".repeat(32)}`,
          review.rail.evidence.expiresAtMs,
        ),
      /invalid-operation/u,
    );
    assert.deepEqual(request.chain, {
      id: "eip155:1",
      name: "Mainnet",
      testnet: false,
      currency: { symbol: "ETH", decimals: 18 },
    });
    assert.deepEqual(request.reviewEvidence, {
      maximumNativeFee: review.nativeFeeCoverage.maximumFee.toString(),
      tokenBalanceAfter: "48",
      nativeBalanceAfter: review.nativeFeeCoverage.remainingMinimum.toString(),
      provenance: "custom",
      warnings: ["unverified-recipient", "custom-token"],
    });
    assert.deepEqual(validateErc20TransferPreflight(review), review);
    assert.throws(() =>
      validateErc20TransferPreflight({
        ...review,
        token: { ...review.token, decimals: 18 },
      }),
    );
  });
});
