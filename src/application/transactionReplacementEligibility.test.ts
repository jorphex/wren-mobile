import assert from "node:assert/strict";
import test from "node:test";
import { Transaction } from "ethers";
import { isReplacementEnvelopeSupported } from "./transactionReplacementEligibility";

const operation = {
  state: "submitted" as const,
  hash: `0x${"a".repeat(64)}` as `0x${string}`,
  chainId: "eip155:11155111" as const,
  profile: "native-transfer-type2-v1" as const,
};
function unsigned(tip: bigint, gasLimit = 21_000n): `0x02${string}` {
  return Transaction.from({
    type: 2,
    chainId: 11155111,
    nonce: 1,
    to: "0x0000000000000000000000000000000000000001",
    value: 1n,
    gasLimit,
    maxFeePerGas: 2_000_000_000n,
    maxPriorityFeePerGas: tip,
    accessList: [],
  }).unsignedSerialized as `0x02${string}`;
}

test("replacement actions require the supported envelope, including positive tip", () => {
  assert.equal(
    isReplacementEnvelopeSupported({
      ...operation,
      unsignedTransaction: unsigned(0n),
    }),
    false,
  );
  assert.equal(
    isReplacementEnvelopeSupported({
      ...operation,
      unsignedTransaction: unsigned(1n),
    }),
    true,
  );
  assert.equal(
    isReplacementEnvelopeSupported({
      ...operation,
      unsignedTransaction: unsigned(1n, 12_500_001n),
    }),
    false,
  );
});

test("malformed, mismatched, and unsubmitted originals cannot offer replacement", () => {
  assert.equal(
    isReplacementEnvelopeSupported({
      ...operation,
      unsignedTransaction: "0x02",
    }),
    false,
  );
  assert.equal(
    isReplacementEnvelopeSupported({
      ...operation,
      chainId: "eip155:1",
      unsignedTransaction: unsigned(1n),
    }),
    false,
  );
  assert.equal(
    isReplacementEnvelopeSupported({
      ...operation,
      state: "interrupted",
      unsignedTransaction: unsigned(1n),
    }),
    false,
  );
});
