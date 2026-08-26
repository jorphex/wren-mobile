import assert from "node:assert/strict";
import test from "node:test";

import type { Erc20TransferSigningRequest } from "../../domain/erc20TransferExecution";
import { encodeErc20TransferRequestForNative } from "./transactionBridge";

const ADDRESS = "0x0000000000000000000000000000000000000001";
const TOKEN = "0x0000000000000000000000000000000000000002";
const HASH = `0x${"1".repeat(64)}` as const;
const UNSIGNED = "0x02aa" as const;

function request(): Erc20TransferSigningRequest {
  return {
    kind: "erc20Transfer",
    phase: "erc20-transfer-signing-request",
    profile: "erc20-transfer-type2-v1",
    confirmable: false,
    operationId: `txop:${"a".repeat(32)}`,
    signer: {
      id: `local:vault:${ADDRESS.toLowerCase()}`,
      type: "private-key",
      address: ADDRESS,
      vaultId: "vault",
      derivationPath: null,
    },
    chain: {
      id: "eip155:8453",
      name: "Base",
      testnet: false,
      currency: { symbol: "ETH", decimals: 18 },
    },
    token: {
      contractAddress: TOKEN,
      decimals: 6,
      provenanceFingerprint: HASH,
    },
    transfer: { recipient: ADDRESS, amount: "1" },
    transaction: {
      chainId: "8453",
      nonce: "0",
      to: TOKEN,
      value: "0",
      data: "0xa9059cbb",
      gasLimit: "1",
      maxFeePerGas: "2",
      maxPriorityFeePerGas: "1",
      unsignedSerialized: UNSIGNED,
    },
    reviewEvidence: {
      maximumNativeFee: "125",
      tokenBalanceAfter: "9",
      nativeBalanceAfter: "1000",
      provenance: "reviewed-catalog",
      warnings: ["unverified-recipient"],
      additionalFee: {
        kind: "op-stack-l1-fee",
        l1Fee: 123n,
        oracle: "0x420000000000000000000000000000000000000F",
        unsignedTransaction: UNSIGNED,
      },
    },
    configFingerprint: HASH,
    preflightReviewFingerprint: HASH,
    evidenceExpiresAtMs: 2,
    createdAtMs: 1,
  };
}

test("Base ERC-20 bridge stringifies L1 fee evidence and omits null signer paths", () => {
  const domain = request();
  const encoded = encodeErc20TransferRequestForNative(domain);

  assert.equal(encoded.reviewEvidence.additionalFee?.l1Fee, "123");
  assert.equal(
    encoded.reviewEvidence.additionalFee?.unsignedTransaction,
    encoded.transaction.unsignedSerialized,
  );
  assert.equal("derivationPath" in encoded.signer, false);
  assert.equal(domain.reviewEvidence.additionalFee?.l1Fee, 123n);
});
