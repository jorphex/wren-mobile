import assert from "node:assert/strict";
import test from "node:test";

import type { SweepNativeCallReviewRequest } from "../../application/sweepExecution";
import { normalizeSweepCallSigningRequest } from "./sweep";

const HASH = `0x${"a".repeat(64)}` as const;
const CONFIG = `0x${"b".repeat(64)}` as const;
const ADDRESS = "0x000000000000000000000000000000000000dEaD";
const RECIPIENT = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
const OPERATION = `txop:${"1".repeat(32)}` as const;
const SESSION_ID = "00000000-0000-4000-8000-000000000000";

function request(
  source: "eth-simulate-v1" | "eth-call-fallback",
): SweepNativeCallReviewRequest {
  const anchored = source === "eth-simulate-v1";
  return {
    kind: "sweep-call-native-review",
    sweepId: `sweep:${"2".repeat(32)}`,
    callIndex: 1,
    callCount: 2,
    continuationSessionId: SESSION_ID,
    call: {
      index: 1,
      kind: "native-transfer",
      to: RECIPIENT,
      data: "0x",
      value: 7n,
    },
    evidence: {
      fingerprint: HASH,
      recipient: RECIPIENT,
    },
    preflight: {
      kind: "sweep-call-preflight-v1",
      evidenceFingerprint: HASH,
      configFingerprint: CONFIG,
      callIndex: 1,
      profile: "native-transfer-type2-v1",
      anchor: { number: 41n, hash: HASH },
      nonce: 9n,
      nativeBalance: { anchored: 1_000n, pending: 900n },
      code: { senderHash: HASH, targetHash: HASH },
      token: null,
      fee: {
        gasEstimate: 21_000n,
        gasLimit: 25_000n,
        maxFeePerGas: 2n,
        maxPriorityFeePerGas: 1n,
        executionMaximumFee: 50_000n,
        l1Fee: 0n,
      },
      simulation: {
        source,
        blockNumber: anchored ? 42n : null,
        blockHash: anchored ? HASH : null,
        parentHash: anchored ? HASH : null,
        gasUsed: anchored ? 21_000n : null,
        succeeded: true,
        returnData: "0x",
      },
      unsignedTransaction: "0x02aa",
      observedAtMs: 100,
      expiresAtMs: 160,
    },
    review: {
      operationId: OPERATION,
      profile: "native-transfer-type2-v1",
      chainId: "eip155:1",
      configFingerprint: CONFIG,
      preflightFingerprint: HASH,
      signerId: `local:${"4".repeat(32)}:${ADDRESS.toLowerCase()}`,
      signerAddress: ADDRESS,
      unsignedTransaction: "0x02aa",
      state: "reviewing",
      rawTransaction: null,
      hash: null,
      createdAt: 101,
      updatedAt: 101,
    },
    profile: "native-transfer-type2-v1",
    signer: {
      id: `local:${"4".repeat(32)}:${ADDRESS.toLowerCase()}`,
      address: ADDRESS,
    },
    chain: { id: "eip155:1", configFingerprint: CONFIG },
    expiresAtMs: 160,
    execution: "sequential-non-atomic",
    nonAtomicWarning: true,
    signal: new AbortController().signal,
  } as unknown as SweepNativeCallReviewRequest;
}

test("Sweep native bridge projection is public-only and wire-safe", () => {
  const normalized = normalizeSweepCallSigningRequest(
    request("eth-simulate-v1"),
  );

  assert.equal(Object.hasOwn(normalized, "signal"), false);
  assert.equal(normalized.confirmable, false);
  assert.equal(normalized.remainingCallsAutoRun, false);
  assert.equal(normalized.call.value, "7");
  assert.equal(normalized.preflight.anchor.number, "41");
  assert.equal(normalized.preflight.fee.gasLimit, "25000");
  assert.equal(normalized.preflight.simulation.blockNumber, "42");
  assert.equal(normalized.preflight.simulation.gasUsed, "21000");
  assert.equal(normalized.continuationSessionId, SESSION_ID);
  assert.equal(Object.hasOwn(normalized, "confirmedPrefix"), false);
});

test("strict eth_call fallback preserves unavailable simulation evidence as null", () => {
  const normalized = normalizeSweepCallSigningRequest(
    request("eth-call-fallback"),
  );

  assert.deepEqual(normalized.preflight.simulation, {
    source: "eth-call-fallback",
    blockNumber: null,
    blockHash: null,
    parentHash: null,
    gasUsed: null,
    succeeded: true,
    returnData: "0x",
  });
});
