import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  createEip1559Envelope,
  createEip1559ReplacementIntent,
  deriveEip1559ReplacementFees,
  editEip1559EnvelopeFees,
} from "../domain/eip1559Envelope";
import { OP_STACK_GAS_PRICE_ORACLE } from "../domain/opStackFee";
import { keccak256 } from "ethers";
import type {
  TransactionReplacementAttempt,
  TransactionReplacementLineage,
} from "../adapters/sqlite/transactionReplacement";
import {
  prepareTransactionReplacement,
  reviewAndSignTransactionReplacement,
  retryUncertainTransactionReplacement,
  submitTransactionReplacement,
  type TransactionReplacementPersistencePort,
} from "./transactionReplacement";

const signer = "0x000000000000000000000000000000000000dEaD";
const target = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
const hash = "0x" + "11".repeat(32);
const config = "0x" + "22".repeat(32);

function lineage(): TransactionReplacementLineage {
  const original = createEip1559Envelope({
    chainId: "eip155:1",
    nonce: 7n,
    to: target,
    value: 1n,
    data: "0x",
    gasLimit: 21_000n,
    maxFeePerGas: 100n,
    maxPriorityFeePerGas: 10n,
  });
  return Object.freeze({
    lineageId: "txrl:" + hash.slice(2),
    originalOperationId: "txop:" + "33".repeat(16),
    originalHash: hash,
    chainId: "eip155:1",
    signerAddress: signer,
    signerAccountId: "local:" + "ab".repeat(16) + ":" + signer.toLowerCase(),
    configFingerprint: config,
    original,
    originalRawTransaction: "0x02" + "00".repeat(64),
    createdAt: 100,
  });
}

function authority(current: TransactionReplacementLineage = lineage()) {
  return {
    async readReplacementAuthority() {
      return {
        signer: {
          id: current.signerAccountId,
          type: "private-key",
          address: current.signerAddress,
          vaultId: "ab".repeat(16),
          derivationPath: null,
        },
        chain: { id: current.chainId, name: "Ethereum", testnet: false },
        configFingerprint: current.configFingerprint,
      };
    },
  };
}

function persistence(
  current: TransactionReplacementAttempt | null = null,
): TransactionReplacementPersistencePort {
  return {
    async admitLineage() {
      return lineage();
    },
    async readLineage() {
      return lineage();
    },
    async readAttempt() {
      return current;
    },
    async readActiveAttempt() {
      return current;
    },
    async beginAttempt(input) {
      assert.equal(input.createdAt, 201);
      assert.deepEqual(input.candidateUnsignedTransactions, [
        lineage().original.unsignedSerialized,
      ]);
      const intent = input.intent as {
        readonly envelope: ReturnType<typeof createEip1559Envelope>;
        readonly fingerprint: string;
        readonly candidateFingerprints: readonly string[];
        readonly market: {
          readonly maxBaseFeePerGas: bigint;
          readonly maxPriorityFeePerGas: bigint;
        };
        readonly replacementKind: "speed-up";
        readonly observedAtMs: number;
        readonly expiresAtMs: number;
      };
      return Object.freeze({
        attemptId: input.attemptId as string,
        lineageId: input.lineageId as string,
        replacementKind: intent.replacementKind,
        state: "reviewing" as const,
        configFingerprint: config,
        preflightFingerprint: intent.fingerprint,
        observedAt: intent.observedAtMs,
        expiresAt: intent.expiresAtMs,
        candidateFingerprints: intent.candidateFingerprints,
        candidateUnsignedTransactions:
          input.candidateUnsignedTransactions as readonly string[],
        market: intent.market,
        replacement: intent.envelope,
        rawTransaction: null,
        hash: null,
        submissionStartedAt: null,
        submissionUncertainAt: null,
        submissionRetryCount: 0 as const,
        submittedAt: null,
        receipt: null,
        createdAt: input.createdAt as number,
        updatedAt: input.updatedAt as number,
      });
    },
    async interruptAttempt() {
      throw new Error("not used");
    },
    async discardRecoveredSignedAttempt() {
      throw new Error("not used");
    },
    async markSignedResolutionRequired() {
      throw new Error("not used");
    },
    async recordSignedAttempt() {
      throw new Error("not used");
    },
    async beginSubmission() {
      throw new Error("not used");
    },
    async beginExactRetry() {
      throw new Error("not used");
    },
    async markSubmissionUncertain() {
      throw new Error("not used");
    },
    async markSubmitted() {
      throw new Error("not used");
    },
    async recordReceipt() {
      throw new Error("not used");
    },
    async recordOriginalReceipt() {
      throw new Error("not used");
    },
  };
}

describe("transaction replacement application", () => {
  test("admits an attempt after, never before, configured-RPC evidence", async () => {
    const clockValues = [100, 201];
    const result = await prepareTransactionReplacement(
      persistence(),
      authority(),
      {
        async observeReplacement({ lineage: current }) {
          return {
            chainId: current.chainId,
            signer: current.signerAddress,
            configFingerprint: current.configFingerprint,
            observedAtMs: 200,
            expiresAtMs: 30_200,
            originalReceipt: null,
            latestNonce: 7n,
            replacementLifecycle: "available",
            liveSameNonce: [current.original],
            market: { maxBaseFeePerGas: 90n, maxPriorityFeePerGas: 10n },
            availableBalance: 10_000_000n,
            additionalFee: { kind: "none" },
          };
        },
      },
      {
        originalOperationId: lineage().originalOperationId,
        replacementKind: "speed-up",
        randomBytes: async () => new Uint8Array(16).fill(4),
        nowMs: () => clockValues.shift() ?? 202,
      },
    );
    assert.equal(result.outcome, "ready");
    if (result.outcome === "ready") {
      assert.equal(result.attempt.createdAt, 201);
      assert.equal(result.intent.replacementLifecycle, "available");
    }
  });

  test("rejects funding that covers the parent but not the bumped replacement", async () => {
    const result = await prepareTransactionReplacement(
      persistence(),
      authority(),
      {
        async observeReplacement({ lineage: current }) {
          return {
            chainId: current.chainId,
            signer: current.signerAddress,
            configFingerprint: current.configFingerprint,
            observedAtMs: 200,
            expiresAtMs: 30_200,
            originalReceipt: null,
            latestNonce: 7n,
            replacementLifecycle: "available",
            liveSameNonce: [current.original],
            market: { maxBaseFeePerGas: 90n, maxPriorityFeePerGas: 10n },
            // The parent costs 2,100,001; the required ten-percent bump costs
            // 2,310,001 and must be funded before a review is admitted.
            availableBalance: 2_200_000n,
            additionalFee: { kind: "none" },
          };
        },
      },
      {
        originalOperationId: lineage().originalOperationId,
        replacementKind: "speed-up",
        randomBytes: async () => new Uint8Array(16),
        nowMs: () => 201,
      },
    );
    assert.deepEqual(result, {
      outcome: "unavailable",
      reason: "insufficient-funds",
    });
  });

  test("includes the exact Base L1 fee in replacement funding", async () => {
    const current = lineage();
    const baseOriginal = createEip1559Envelope({
      chainId: "eip155:8453",
      nonce: current.original.nonce,
      to: current.original.to,
      value: current.original.value,
      data: current.original.data,
      gasLimit: current.original.gasLimit,
      maxFeePerGas: current.original.maxFeePerGas,
      maxPriorityFeePerGas: current.original.maxPriorityFeePerGas,
    });
    const base = Object.freeze({
      ...current,
      chainId: "eip155:8453",
      original: baseOriginal,
      originalRawTransaction: baseOriginal.unsignedSerialized,
    });
    const market = { maxBaseFeePerGas: 90n, maxPriorityFeePerGas: 10n };
    const replacement = editEip1559EnvelopeFees(
      baseOriginal,
      deriveEip1559ReplacementFees(baseOriginal, [baseOriginal], market),
    );
    const result = await prepareTransactionReplacement(
      {
        ...persistence(),
        async admitLineage() {
          return base;
        },
        async readActiveAttempt() {
          return null;
        },
        async beginAttempt() {
          throw new Error("insufficient funding must not persist");
        },
      },
      authority(base),
      {
        async observeReplacement() {
          return {
            chainId: base.chainId,
            signer: base.signerAddress,
            configFingerprint: base.configFingerprint,
            observedAtMs: 200,
            expiresAtMs: 30_200,
            originalReceipt: null,
            latestNonce: baseOriginal.nonce,
            replacementLifecycle: "available",
            liveSameNonce: [baseOriginal],
            market,
            availableBalance: replacement.maximumCost + 6n,
            additionalFee: {
              kind: "op-stack-l1-fee",
              oracle: OP_STACK_GAS_PRICE_ORACLE,
              candidates: [
                {
                  unsignedTransaction: baseOriginal.unsignedSerialized,
                  l1Fee: 1n,
                },
              ],
              replacement: {
                unsignedTransaction: replacement.unsignedSerialized,
                l1Fee: 7n,
              },
            },
          };
        },
      },
      {
        replacementKind: "speed-up",
        originalOperationId: base.originalOperationId,
        randomBytes: async () => new Uint8Array(16),
        nowMs: (() => {
          const values = [100, 201];
          return () => values.shift() ?? 201;
        })(),
      },
    );
    assert.deepEqual(result, {
      outcome: "unavailable",
      reason: "insufficient-funds",
    });
  });

  test("rejects selected account or configured-chain drift before replacement preflight", async () => {
    let preflightReads = 0;
    await assert.rejects(
      prepareTransactionReplacement(
        persistence(),
        {
          async readReplacementAuthority() {
            return {
              signer: {
                id: lineage().signerAccountId,
                type: "private-key",
                address: lineage().signerAddress,
                vaultId: "bb".repeat(16),
                derivationPath: null,
              },
              chain: { id: "eip155:2", name: "Wrong", testnet: false },
              configFingerprint: config,
            };
          },
        },
        {
          async observeReplacement() {
            preflightReads += 1;
            throw new Error("must not read");
          },
        },
        {
          originalOperationId: lineage().originalOperationId,
          replacementKind: "speed-up",
          randomBytes: async () => new Uint8Array(16),
          nowMs: () => 100,
        },
      ),
      /invalid-port-result/u,
    );
    assert.equal(preflightReads, 0);
  });

  test("rejects a malformed selected secret account before native authority use", async () => {
    await assert.rejects(
      prepareTransactionReplacement(
        persistence(),
        {
          async readReplacementAuthority() {
            const current = lineage();
            return {
              signer: {
                id: current.signerAccountId,
                type: "private-key",
                address: current.signerAddress,
                vaultId: "not-a-vault-id",
                derivationPath: null,
              },
              chain: { id: current.chainId, name: "Ethereum", testnet: false },
              configFingerprint: current.configFingerprint,
            };
          },
        },
        {
          async observeReplacement() {
            throw new Error("must not read");
          },
        },
        {
          originalOperationId: lineage().originalOperationId,
          replacementKind: "speed-up",
          randomBytes: async () => new Uint8Array(16),
          nowMs: () => 100,
        },
      ),
      /invalid-port-result/u,
    );
  });

  test("does not implicitly resend an uncertain replacement", async () => {
    const base = lineage();
    const attempt = Object.freeze({
      attemptId: "txra:" + "44".repeat(16),
      lineageId: base.lineageId,
      replacementKind: "speed-up" as const,
      state: "submission-uncertain" as const,
      configFingerprint: config,
      preflightFingerprint: "0x" + "55".repeat(32),
      observedAt: 100,
      expiresAt: 30_100,
      candidateFingerprints: [base.original.fingerprint],
      candidateUnsignedTransactions: [base.original.unsignedSerialized],
      market: { maxBaseFeePerGas: 90n, maxPriorityFeePerGas: 10n },
      replacement: base.original,
      rawTransaction: "0x02" + "00".repeat(64),
      hash: "0x" + "66".repeat(32),
      submissionStartedAt: 101,
      submissionUncertainAt: 102,
      submissionRetryCount: 0 as const,
      submittedAt: null,
      receipt: null,
      createdAt: 100,
      updatedAt: 102,
    });
    let submissions = 0;
    const result = await submitTransactionReplacement(
      persistence(attempt),
      {
        async observeReplacement() {
          throw new Error("not reached");
        },
      },
      authority(base),
      {
        async submitReplacement() {
          submissions += 1;
          return { outcome: "accepted", transactionHash: attempt.hash };
        },
      },
      {
        attemptId: attempt.attemptId,
        nowMs: () => 200,
      },
    );
    assert.equal(result.outcome, "unavailable");
    if (result.outcome === "unavailable") {
      assert.equal(result.reason, "submission-uncertain");
    }
    assert.equal(submissions, 0);
  });

  test("requires receipt-only resolution when the original wins after signing", async () => {
    const base = lineage();
    const signed: TransactionReplacementAttempt = Object.freeze({
      attemptId: "txra:" + "4a".repeat(16),
      lineageId: base.lineageId,
      replacementKind: "speed-up",
      state: "signed",
      configFingerprint: config,
      preflightFingerprint: "0x" + "55".repeat(32),
      observedAt: 100,
      expiresAt: 30_100,
      candidateFingerprints: [base.original.fingerprint],
      candidateUnsignedTransactions: [base.original.unsignedSerialized],
      market: { maxBaseFeePerGas: 90n, maxPriorityFeePerGas: 10n },
      replacement: base.original,
      rawTransaction: "0x02" + "00".repeat(64),
      hash: "0x" + "66".repeat(32),
      submissionStartedAt: null,
      submissionUncertainAt: null,
      submissionRetryCount: 0,
      submittedAt: null,
      receipt: null,
      createdAt: 100,
      updatedAt: 100,
    });
    let resolutionTransitions = 0;
    let submissions = 0;
    const result = await submitTransactionReplacement(
      {
        ...persistence(signed),
        async markSignedResolutionRequired(input) {
          resolutionTransitions += 1;
          assert.deepEqual(input, {
            attemptId: signed.attemptId,
            expectedUpdatedAt: signed.updatedAt,
            updatedAt: 200,
          });
          return Object.freeze({
            ...signed,
            state: "signed-resolution-required" as const,
            updatedAt: 200,
          });
        },
      },
      {
        async observeReplacement({ lineage: current }) {
          return {
            chainId: current.chainId,
            signer: current.signerAddress,
            configFingerprint: current.configFingerprint,
            observedAtMs: signed.observedAt,
            expiresAtMs: signed.expiresAt,
            originalReceipt: { observed: true },
            latestNonce: 7n,
            replacementLifecycle: "available",
            liveSameNonce: [current.original, signed.replacement],
            market: signed.market,
            availableBalance: 10_000_000n,
            additionalFee: { kind: "none" },
          };
        },
      },
      authority(base),
      {
        async submitReplacement() {
          submissions += 1;
          return { outcome: "accepted", transactionHash: signed.hash };
        },
      },
      { attemptId: signed.attemptId, nowMs: () => 200 },
    );
    assert.equal(result.outcome, "unavailable");
    if (result.outcome === "unavailable") {
      assert.equal(result.reason, "original-receipt-observed");
      assert.equal(result.attempt.state, "signed-resolution-required");
    }
    assert.equal(resolutionTransitions, 1);
    assert.equal(submissions, 0);
  });

  test("retries an uncertain replacement once with only its exact stored bytes", async () => {
    const base = lineage();
    let state: TransactionReplacementAttempt = Object.freeze({
      attemptId: "txra:" + "45".repeat(16),
      lineageId: base.lineageId,
      replacementKind: "speed-up",
      state: "submission-uncertain",
      configFingerprint: config,
      preflightFingerprint: "0x" + "55".repeat(32),
      observedAt: 100,
      expiresAt: 30_100,
      candidateFingerprints: [base.original.fingerprint],
      candidateUnsignedTransactions: [base.original.unsignedSerialized],
      market: { maxBaseFeePerGas: 90n, maxPriorityFeePerGas: 10n },
      replacement: base.original,
      rawTransaction: "0x02" + "00".repeat(64),
      hash: "0x" + "66".repeat(32),
      submissionStartedAt: 101,
      submissionUncertainAt: 102,
      submissionRetryCount: 0,
      submittedAt: null,
      receipt: null,
      createdAt: 100,
      updatedAt: 102,
    });
    let submissionCount = 0;
    const port = persistence(state);
    const result = await retryUncertainTransactionReplacement(
      {
        ...port,
        async readAttempt() {
          return state;
        },
        async beginExactRetry(input) {
          assert.deepEqual(input, {
            attemptId: state.attemptId,
            expectedUpdatedAt: 102,
            updatedAt: 200,
          });
          state = Object.freeze({
            ...state,
            state: "submitting",
            submissionRetryCount: 1,
            submissionStartedAt: 200,
            updatedAt: 200,
          });
          return state;
        },
        async markSubmitted(input) {
          const updatedAt = (input as { readonly updatedAt: number }).updatedAt;
          state = Object.freeze({
            ...state,
            state: "submitted",
            submittedAt: updatedAt,
            updatedAt,
          });
          return state;
        },
      },
      {
        async observeReplacement() {
          return {
            chainId: base.chainId,
            signer: base.signerAddress,
            configFingerprint: base.configFingerprint,
            observedAtMs: 200,
            expiresAtMs: 30_200,
            originalReceipt: null,
            latestNonce: 7n,
            replacementLifecycle: "submission-uncertain",
            liveSameNonce: [base.original],
            market: { maxBaseFeePerGas: 90n, maxPriorityFeePerGas: 10n },
            availableBalance: 10_000_000n,
            additionalFee: { kind: "none" },
          };
        },
      },
      authority(base),
      {
        async getReplacementReceipt() {
          return {
            initialAuthority: {
              chainId: base.chainId,
              configFingerprint: base.configFingerprint,
            },
            firstReplacementReceipt: null,
            firstOriginalReceipt: null,
            finalAuthority: {
              chainId: base.chainId,
              configFingerprint: base.configFingerprint,
            },
            finalReplacementReceipt: null,
            finalOriginalReceipt: null,
          };
        },
      },
      {
        async submitReplacement(input) {
          submissionCount += 1;
          assert.equal(input.rawTransaction, "0x02" + "00".repeat(64));
          assert.equal(input.transactionHash, "0x" + "66".repeat(32));
          return {
            outcome: "accepted",
            transactionHash: input.transactionHash,
          };
        },
      },
      { attemptId: state.attemptId, nowMs: () => 200 },
    );
    assert.equal(result.outcome, "submitted");
    assert.equal(submissionCount, 1);
    assert.equal(state.submissionRetryCount, 1);
  });

  test("does not treat the current signed child as an external candidate", async () => {
    const base = lineage();
    const intent = createEip1559ReplacementIntent({
      kind: "speed-up",
      originalHash: base.originalHash as never,
      original: base.original,
      signer: base.signerAddress,
      configFingerprint: base.configFingerprint as never,
      observedAtMs: 100,
      expiresAtMs: 30_100,
      originalReceipt: null,
      latestNonce: base.original.nonce,
      replacementLifecycle: "available",
      liveSameNonce: [base.original],
      market: { maxBaseFeePerGas: 90n, maxPriorityFeePerGas: 10n },
      additionalFee: { kind: "none" },
    });
    const attempt: TransactionReplacementAttempt = Object.freeze({
      attemptId: "txra:" + "46".repeat(16),
      lineageId: base.lineageId,
      replacementKind: "speed-up",
      state: "signed",
      configFingerprint: base.configFingerprint,
      preflightFingerprint: intent.fingerprint,
      observedAt: intent.observedAtMs,
      expiresAt: intent.expiresAtMs,
      candidateFingerprints: intent.candidateFingerprints,
      candidateUnsignedTransactions: [base.original.unsignedSerialized],
      market: intent.market,
      replacement: intent.envelope,
      rawTransaction: "0x02" + "00".repeat(64),
      hash: "0x" + "67".repeat(32),
      submissionStartedAt: null,
      submissionUncertainAt: null,
      submissionRetryCount: 0,
      submittedAt: null,
      receipt: null,
      createdAt: 100,
      updatedAt: 100,
    });
    let submissions = 0;
    let submitting = attempt;
    const result = await submitTransactionReplacement(
      {
        ...persistence(attempt),
        async beginSubmission() {
          submitting = Object.freeze({
            ...attempt,
            state: "submitting" as const,
            submissionStartedAt: 200,
            updatedAt: 200,
          });
          return submitting;
        },
        async markSubmissionUncertain() {
          return Object.freeze({
            ...submitting,
            state: "submission-uncertain" as const,
            submissionUncertainAt: 201,
            updatedAt: 201,
          });
        },
      },
      {
        async observeReplacement(input) {
          assert.equal(input.excludingAttemptId, attempt.attemptId);
          return {
            chainId: base.chainId,
            signer: base.signerAddress,
            configFingerprint: base.configFingerprint,
            observedAtMs: attempt.observedAt,
            expiresAtMs: attempt.expiresAt,
            originalReceipt: null,
            latestNonce: base.original.nonce,
            replacementLifecycle: "available",
            // Signed attempts must be seen independently once. It is removed
            // only from the external fee-floor/intent commitment set.
            liveSameNonce: [base.original, attempt.replacement],
            market: attempt.market,
            availableBalance: 10_000_000n,
            additionalFee: { kind: "none" },
          };
        },
      },
      authority(base),
      {
        async submitReplacement() {
          submissions += 1;
          throw new Error("transport unresolved");
        },
      },
      { attemptId: attempt.attemptId, nowMs: () => 200 },
    );
    // The exact self presence passes evidence admission; only the transport
    // leaves this exact signed child uncertain.
    assert.equal(result.outcome, "uncertain");
    assert.equal(submissions, 1);
  });

  test("passes only raw-keccak ordered candidate bytes to native review", async () => {
    const base = lineage();
    let selected:
      | Readonly<{
          candidate: ReturnType<typeof createEip1559Envelope>;
          intent: ReturnType<typeof createEip1559ReplacementIntent>;
        }>
      | undefined;
    for (let fee = 101n; fee < 180n; fee += 1n) {
      const candidate = createEip1559Envelope({
        chainId: base.chainId,
        nonce: base.original.nonce,
        to: base.original.to,
        value: base.original.value,
        data: base.original.data,
        gasLimit: base.original.gasLimit,
        maxFeePerGas: fee,
        maxPriorityFeePerGas: 10n,
      });
      const intent = createEip1559ReplacementIntent({
        kind: "speed-up",
        originalHash: base.originalHash as never,
        original: base.original,
        signer: base.signerAddress,
        configFingerprint: base.configFingerprint as never,
        observedAtMs: 100,
        expiresAtMs: 30_100,
        originalReceipt: null,
        latestNonce: 7n,
        replacementLifecycle: "available",
        liveSameNonce: [base.original, candidate],
        market: { maxBaseFeePerGas: 90n, maxPriorityFeePerGas: 10n },
        additionalFee: { kind: "none" },
      });
      const domainOrder = intent.candidateFingerprints;
      const rawOrder = [base.original, candidate]
        .sort((left, right) =>
          keccak256(left.unsignedSerialized).localeCompare(
            keccak256(right.unsignedSerialized),
          ),
        )
        .map((value) => value.fingerprint);
      if (domainOrder.join("") !== rawOrder.join("")) {
        selected = Object.freeze({ candidate, intent });
        break;
      }
    }
    assert.ok(selected, "test vectors must differ in commitment order");
    const vector = selected as NonNullable<typeof selected>;
    const attempt: TransactionReplacementAttempt = Object.freeze({
      attemptId: "txra:" + "77".repeat(16),
      lineageId: base.lineageId,
      replacementKind: "speed-up",
      state: "reviewing",
      configFingerprint: base.configFingerprint,
      preflightFingerprint: vector.intent.fingerprint,
      observedAt: vector.intent.observedAtMs,
      expiresAt: vector.intent.expiresAtMs,
      candidateFingerprints: vector.intent.candidateFingerprints,
      candidateUnsignedTransactions: vector.intent.candidateFingerprints.map(
        (fingerprint) =>
          [base.original, vector.candidate].find(
            (candidate) => candidate.fingerprint === fingerprint,
          )?.unsignedSerialized as string,
      ),
      market: vector.intent.market,
      replacement: vector.intent.envelope,
      rawTransaction: null,
      hash: null,
      submissionStartedAt: null,
      submissionUncertainAt: null,
      submissionRetryCount: 0,
      submittedAt: null,
      receipt: null,
      createdAt: 100,
      updatedAt: 100,
    });
    let nativeCandidates: readonly Readonly<{
      readonly unsignedSerialized: string;
    }>[] = [];
    const port = persistence(attempt);
    const result = await reviewAndSignTransactionReplacement(
      {
        ...port,
        async interruptAttempt() {
          return Object.freeze({ ...attempt, state: "interrupted" as const });
        },
      },
      {
        async observeReplacement(input) {
          assert.equal(input.observedAtMs, vector.intent.observedAtMs);
          assert.equal(input.expiresAtMs, vector.intent.expiresAtMs);
          assert.equal(input.excludingAttemptId, attempt.attemptId);
          return {
            chainId: base.chainId,
            signer: base.signerAddress,
            configFingerprint: base.configFingerprint,
            observedAtMs: vector.intent.observedAtMs,
            expiresAtMs: vector.intent.expiresAtMs,
            originalReceipt: null,
            latestNonce: 7n,
            replacementLifecycle: "available",
            liveSameNonce: [base.original, vector.candidate],
            market: vector.intent.market,
            availableBalance: 10_000_000n,
            additionalFee: { kind: "none" },
          };
        },
      },
      authority(base),
      {
        async reviewReplacement(input) {
          nativeCandidates = input.candidateUnsignedTransactions;
          return { outcome: "rejected", identity: input.attemptId };
        },
        async cancelReplacement() {},
      },
      { attemptId: attempt.attemptId, nowMs: () => 200 },
    );
    assert.equal(result.outcome, "rejected");
    assert.deepEqual(
      nativeCandidates.map((candidate) =>
        keccak256(candidate.unsignedSerialized),
      ),
      [...nativeCandidates]
        .map((candidate) => keccak256(candidate.unsignedSerialized))
        .sort(),
    );
    assert.ok(
      nativeCandidates.every(
        (candidate) => "fingerprint" in candidate === false,
      ),
    );
  });
});
