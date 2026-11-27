import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  assertEip1559ReplacementFeeFloor,
  assertEip1559ReplacementIntentStable,
  createEip1559Envelope,
  createEip1559ReplacementIntent,
  deriveEip1559ReplacementFees,
  editEip1559EnvelopeFees,
  Eip1559EnvelopeError,
  increaseEip1559FeeByTenPercent,
  snapshotEip1559Envelope,
  snapshotEip1559ReplacementIntent,
} from "./eip1559Envelope";
import { OP_STACK_GAS_PRICE_ORACLE } from "./opStackFee";

const SENDER = "0x000000000000000000000000000000000000dEaD";
const TARGET = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
const HASH = `0x${"a".repeat(64)}` as const;
const CONFIG = `0x${"b".repeat(64)}` as const;

function envelope(overrides: Record<string, unknown> = {}) {
  return createEip1559Envelope({
    chainId: "eip155:1",
    nonce: 7n,
    to: TARGET,
    value: 5n,
    data: "0x1234",
    gasLimit: 21_000n,
    maxFeePerGas: 100n,
    maxPriorityFeePerGas: 10n,
    ...overrides,
  });
}

function replacementInput(overrides: Record<string, unknown> = {}) {
  const original = envelope();
  const sibling = envelope({ maxFeePerGas: 120n, maxPriorityFeePerGas: 20n });
  return {
    kind: "speed-up",
    originalHash: HASH,
    original,
    signer: SENDER,
    configFingerprint: CONFIG,
    observedAtMs: 1_700_000_000_000,
    expiresAtMs: 1_700_000_060_000,
    originalReceipt: null,
    latestNonce: 7n,
    replacementLifecycle: "available",
    liveSameNonce: [original, sibling],
    market: { maxBaseFeePerGas: 130n, maxPriorityFeePerGas: 5n },
    additionalFee: { kind: "none" },
    ...overrides,
  };
}

function intent(overrides: Record<string, unknown> = {}) {
  return createEip1559ReplacementIntent(replacementInput(overrides));
}

function expectCode(
  code: Eip1559EnvelopeError["code"],
  operation: () => unknown,
): void {
  assert.throws(
    operation,
    (error) => error instanceof Eip1559EnvelopeError && error.code === code,
  );
}

describe("selected EIP-1559 envelope", () => {
  test("serializes a type-2 call with an empty access list and derives costs", () => {
    const value = envelope();
    assert.equal(value.profile, "eip1559-envelope-type2-v1");
    assert.deepEqual(value.accessList, []);
    assert.match(value.unsignedSerialized, /^0x02(?:[0-9a-f]{2})+$/u);
    assert.equal(value.maximumFee, 2_100_000n);
    assert.equal(value.maximumCost, 2_100_005n);
    assert.deepEqual(snapshotEip1559Envelope(value), value);
    expectCode("invalid-envelope", () =>
      createEip1559Envelope({
        chainId: "eip155:1",
        nonce: 0n,
        value: 0n,
        data: "0x",
        gasLimit: 21_000n,
        maxFeePerGas: 1n,
        maxPriorityFeePerGas: 1n,
      }),
    );
    expectCode("invalid-envelope", () =>
      createEip1559Envelope({
        ...value,
        type: "0x1",
      }),
    );
    expectCode("invalid-envelope", () =>
      createEip1559Envelope({
        chainId: "eip155:1",
        nonce: 1n,
        to: TARGET,
        value: 0n,
        data: "0x",
        gasLimit: 21_000n,
        maxFeePerGas: 10n,
        maxPriorityFeePerGas: 11n,
      }),
    );
  });

  test("fee edits change only fee fields and force new exact bytes", () => {
    const original = envelope();
    const edited = editEip1559EnvelopeFees(original, {
      maxFeePerGas: 150n,
      maxPriorityFeePerGas: 25n,
    });
    assert.equal(edited.nonce, original.nonce);
    assert.equal(edited.to, original.to);
    assert.equal(edited.value, original.value);
    assert.equal(edited.data, original.data);
    assert.notEqual(edited.unsignedSerialized, original.unsignedSerialized);
    assert.notEqual(edited.fingerprint, original.fingerprint);
    expectCode("invalid-fee-edit", () =>
      editEip1559EnvelopeFees(original, {
        maxFeePerGas: 1n,
        maxPriorityFeePerGas: 2n,
      }),
    );
    expectCode("invalid-envelope", () =>
      snapshotEip1559Envelope({ ...original, maximumCost: 1n }),
    );
  });

  test("uses independent 10% ceilings for all live same-nonce type-2 candidates", () => {
    const original = envelope();
    const sibling = envelope({ maxFeePerGas: 80n, maxPriorityFeePerGas: 20n });
    assert.equal(increaseEip1559FeeByTenPercent(0n), 1n);
    assert.equal(increaseEip1559FeeByTenPercent(101n), 112n);
    assert.deepEqual(
      deriveEip1559ReplacementFees(original, [original, sibling], {
        maxBaseFeePerGas: 90n,
        maxPriorityFeePerGas: 5n,
      }),
      { maxFeePerGas: 110n, maxPriorityFeePerGas: 22n },
    );
    const tooLow = editEip1559EnvelopeFees(original, {
      maxFeePerGas: 109n,
      maxPriorityFeePerGas: 22n,
    });
    expectCode("replacement-fees-too-low", () =>
      assertEip1559ReplacementFeeFloor(tooLow, [original, sibling]),
    );
    expectCode("replacement-unavailable", () =>
      deriveEip1559ReplacementFees(original, [sibling], {
        maxBaseFeePerGas: 1n,
        maxPriorityFeePerGas: 1n,
      }),
    );
    expectCode("replacement-unavailable", () =>
      deriveEip1559ReplacementFees(original, [original, original], {
        maxBaseFeePerGas: 1n,
        maxPriorityFeePerGas: 1n,
      }),
    );
    const forward = intent({ liveSameNonce: [original, sibling] });
    const reverse = intent({ liveSameNonce: [sibling, original] });
    assert.deepEqual(
      forward.candidateFingerprints,
      reverse.candidateFingerprints,
    );
    assert.equal(forward.fingerprint, reverse.fingerprint);
  });

  test("builds only receipt-unobserved local type-2 Speed Up and Cancel attempts", () => {
    const speed = intent();
    assert.equal(speed.semantics, "attempt-only");
    assert.equal(speed.replacementLifecycle, "available");
    assert.equal(speed.envelope.to, TARGET);
    assert.equal(speed.envelope.value, 5n);
    assert.equal(speed.envelope.data, "0x1234");
    assert.equal(speed.envelope.nonce, 7n);
    assert.equal(speed.envelope.maxPriorityFeePerGas, 22n);
    assert.equal(speed.envelope.maxFeePerGas, 135n);
    const cancel = intent({ kind: "cancel", cancellationGasLimit: 22_000n });
    assert.equal(cancel.envelope.to, SENDER);
    assert.equal(cancel.envelope.value, 0n);
    assert.equal(cancel.envelope.data, "0x");
    assert.equal(cancel.envelope.gasLimit, 22_000n);
    assert.deepEqual(snapshotEip1559ReplacementIntent(speed), speed);
    const creation = envelope({
      to: null,
      data: `0x${"ab".repeat(2_048)}`,
      gasLimit: 100_000n,
    });
    const fasterCreation = intent({
      original: creation,
      liveSameNonce: [creation],
    });
    assert.equal(fasterCreation.envelope.to, null);
    assert.equal(fasterCreation.envelope.data, creation.data);
    assert.equal(fasterCreation.envelope.nonce, creation.nonce);
    expectCode("original-nonce-advanced", () => intent({ latestNonce: 8n }));
    expectCode("cancellation-gas-unavailable", () =>
      intent({ kind: "cancel", cancellationGasLimit: undefined }),
    );
    const withGasLimit = {
      ...replacementInput({ kind: "cancel" }),
      cancellationGasLimit: 22_000n,
    };
    const { cancellationGasLimit: omittedGasLimit, ...withoutGasLimit } =
      withGasLimit;
    assert.equal(omittedGasLimit, 22_000n);
    expectCode("cancellation-gas-unavailable", () =>
      createEip1559ReplacementIntent(withoutGasLimit),
    );
    expectCode("original-receipt-present", () =>
      intent({ originalReceipt: "present" }),
    );
    expectCode("replacement-already-pending", () =>
      intent({ replacementLifecycle: "already-pending" }),
    );
    expectCode("replacement-submission-uncertain", () =>
      intent({ replacementLifecycle: "submission-uncertain" }),
    );
    expectCode("replacement-candidates-unavailable", () =>
      intent({ liveSameNonce: [envelope({ nonce: 8n })] }),
    );
  });

  test("binds every fresh market and candidate fact into immutable replacement evidence", () => {
    const expected = intent();
    const identical = intent();
    assert.deepEqual(
      assertEip1559ReplacementIntentStable(expected, identical),
      identical,
    );
    const changedMarket = intent({
      market: { maxBaseFeePerGas: 131n, maxPriorityFeePerGas: 5n },
    });
    expectCode("replacement-evidence-changed", () =>
      assertEip1559ReplacementIntentStable(expected, changedMarket),
    );
    expectCode("invalid-replacement", () =>
      snapshotEip1559ReplacementIntent({
        ...expected,
        candidateFingerprints: [expected.originalFingerprint],
      }),
    );
  });

  test("binds exact Base L1 fees to every candidate and the replacement", () => {
    const original = envelope({ chainId: "eip155:8453" });
    const sibling = envelope({
      chainId: "eip155:8453",
      maxFeePerGas: 120n,
      maxPriorityFeePerGas: 20n,
    });
    const market = { maxBaseFeePerGas: 130n, maxPriorityFeePerGas: 5n };
    const replacement = editEip1559EnvelopeFees(
      original,
      deriveEip1559ReplacementFees(original, [original, sibling], market),
    );
    const candidates = [original, sibling].sort((left, right) =>
      left.fingerprint.localeCompare(right.fingerprint),
    );
    const additionalFee = {
      kind: "op-stack-l1-fee" as const,
      oracle: OP_STACK_GAS_PRICE_ORACLE,
      candidates: candidates.map((candidate, index) => ({
        unsignedTransaction: candidate.unsignedSerialized,
        l1Fee: BigInt(index + 3),
      })),
      replacement: {
        unsignedTransaction: replacement.unsignedSerialized,
        l1Fee: 9n,
      },
    };
    const base = createEip1559ReplacementIntent({
      ...replacementInput({
        original,
        liveSameNonce: [sibling, original],
        market,
      }),
      additionalFee,
    });
    assert.equal(base.additionalFee.kind, "op-stack-l1-fee");
    assert.equal(base.additionalFee.replacement.l1Fee, 9n);
    assert.deepEqual(snapshotEip1559ReplacementIntent(base), base);
    const changed = createEip1559ReplacementIntent({
      ...replacementInput({ original, liveSameNonce: candidates, market }),
      additionalFee: {
        ...additionalFee,
        replacement: { ...additionalFee.replacement, l1Fee: 10n },
      },
    });
    assert.notEqual(base.fingerprint, changed.fingerprint);
    expectCode("invalid-replacement", () =>
      createEip1559ReplacementIntent({
        ...replacementInput({ original, liveSameNonce: candidates, market }),
        additionalFee: { kind: "none" },
      }),
    );
  });
});
