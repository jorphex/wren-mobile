import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { Transaction } from "ethers";

import {
  classifyEvmCode,
  createNativeTransferPreflight,
  deriveEip1559FeeInput,
  NATIVE_TRANSFER_PREFLIGHT_VALIDATION,
  NativeTransferPreflightError,
  parseCanonicalEthereumQuantity,
  parseCanonicalUint64Quantity,
  prepareNativeTransferPreflight,
  revalidateNativeTransferPreflight,
  type NativeTransferPreflightInput,
} from "./nativeTransferPreflight";
import { prepareEip1559FeeEdit } from "./eip1559FeeEdit";
import { OP_STACK_GAS_PRICE_ORACLE } from "./opStackFee";

const SENDER = "0x000000000000000000000000000000000000dEaD";
const RECIPIENT = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
const HASH_A = `0x${"a".repeat(64)}`;
const HASH_B = `0x${"b".repeat(64)}`;

function validInput(): NativeTransferPreflightInput {
  return {
    signer: {
      id: `local:${"1".repeat(32)}:${SENDER.toLowerCase()}`,
      type: "seed",
      address: SENDER,
      vaultId: "1".repeat(32),
      derivationPath: "m/44'/60'/0'/0/0",
    },
    chain: {
      id: "eip155:1",
      name: "Mainnet",
      testnet: false,
      currency: { symbol: "ETH", decimals: 18 },
    },
    recipient: { address: RECIPIENT },
    amount: { decimal: "1", baseUnits: 1_000_000_000_000_000_000n },
    configFingerprint: HASH_A,
    additionalFeeSemantics: "none",
    anchoredBlock: { number: "0x64", hash: HASH_B, gasLimit: "0x1c9c380" },
    balances: { anchored: "0x1bc16d674ec80000", pending: "0x1bc16d674ec80000" },
    nonces: { anchored: "0x7", pending: "0x7" },
    code: { sender: "0x", recipient: "0x" },
    gasEstimate: "0x5208",
    fee: {
      kind: "eip1559",
      nextBaseFeePerGas: "0x3b9aca00",
      maxPriorityFeePerGas: "0x3b9aca00",
      maxFeePerGas: "0x870ab1a8",
    },
    observedAtMs: 1_700_000_000_000,
    expiresAtMs: 1_700_000_060_000,
  };
}

function finalReview(input = validInput()) {
  const prepared = prepareNativeTransferPreflight(input);
  return createNativeTransferPreflight({
    prepared,
    simulation: {
      blockNumber: "0x65",
      blockHash: HASH_A,
      parentHash: HASH_B,
      gasUsed: "0x5208",
      callCount: 1,
      succeeded: true,
    },
    evaluatedAtMs: input.observedAtMs + 1,
  });
}

function validBaseInput(l1Fee = 0x123n): NativeTransferPreflightInput {
  const source = validInput();
  const unsignedTransaction = Transaction.from({
    type: 2,
    chainId: 8453n,
    nonce: 7,
    to: RECIPIENT,
    value: source.amount.baseUnits,
    gasLimit: 31_500n,
    maxFeePerGas: 2_265_625_000n,
    maxPriorityFeePerGas: 1_000_000_000n,
    data: "0x",
    accessList: [],
  }).unsignedSerialized as `0x02${string}`;
  return {
    ...source,
    chain: { ...source.chain, id: "eip155:8453", name: "Base" },
    additionalFeeSemantics: "op-stack-l1-fee",
    additionalFee: {
      kind: "op-stack-l1-fee",
      l1Fee: `0x${l1Fee.toString(16)}`,
      oracle: OP_STACK_GAS_PRICE_ORACLE,
      unsignedTransaction,
    },
  };
}

function feeEditedInput(): NativeTransferPreflightInput {
  const source = validInput();
  const original = prepareNativeTransferPreflight(source).unsignedTransaction;
  if (original.type !== "eip1559") throw new Error("expected type 2");
  const feeEdit = prepareEip1559FeeEdit({
    source: {
      operationId: `txop:${"c".repeat(32)}`,
      profile: "native-transfer-type2-v1",
      chainId: "eip155:1",
      configFingerprint: HASH_A,
      preflightFingerprint: HASH_B,
      signerId: source.signer.id,
      signerAddress: source.signer.address,
      unsignedTransaction: original.serialized as `0x02${string}`,
      state: "reviewing",
      createdAt: source.observedAtMs - 1,
      updatedAt: source.observedAtMs,
    },
    fees: {
      maxFeePerGas: original.maxFeePerGas + 1n,
      maxPriorityFeePerGas: original.maxPriorityFeePerGas,
    },
    observedAtMs: source.observedAtMs,
    expiresAtMs: source.expiresAtMs,
  });
  return {
    ...source,
    feePolicy: "user-override",
    feeEdit,
    fee: {
      kind: "eip1559",
      nextBaseFeePerGas:
        source.fee.kind === "eip1559" ? source.fee.nextBaseFeePerGas : "0x0",
      maxPriorityFeePerGas: `0x${feeEdit.fees.maxPriorityFeePerGas.toString(16)}`,
      maxFeePerGas: `0x${feeEdit.fees.maxFeePerGas.toString(16)}`,
    },
  };
}

function expectCode(code: string, operation: () => unknown): void {
  assert.throws(
    operation,
    (error) =>
      error instanceof NativeTransferPreflightError && error.code === code,
  );
}

describe("native transfer preflight", () => {
  test("requires exact transaction-bound Base L1 fee evidence", () => {
    const input = validBaseInput();
    const review = finalReview(input);

    assert.equal(review.chain.id, "eip155:8453");
    assert.equal(review.evidence.additionalFee?.l1Fee, 0x123n);
    assert.equal(
      review.maximumCost,
      review.amount.baseUnits + review.maximumFee + 0x123n,
    );
    assert.deepEqual(revalidateNativeTransferPreflight(review), review);

    expectCode(
      NATIVE_TRANSFER_PREFLIGHT_VALIDATION.AdditionalFeeUnsupported,
      () =>
        prepareNativeTransferPreflight({
          ...input,
          additionalFee: undefined,
          additionalFeeSemantics: "none",
        }),
    );
    expectCode(
      NATIVE_TRANSFER_PREFLIGHT_VALIDATION.AdditionalFeeUnsupported,
      () =>
        prepareNativeTransferPreflight({
          ...input,
          additionalFee: {
            ...input.additionalFee!,
            unsignedTransaction: `${input.additionalFee!.unsignedTransaction}00`,
          },
        }),
    );
  });

  test("derives an immutable EIP-1559 evidence review and exact simulation call", () => {
    const input = validInput();
    const prepared = prepareNativeTransferPreflight(input);
    const review = finalReview(input);

    assert.deepEqual(prepared.simulationCall, {
      type: "0x2",
      nonce: "0x7",
      from: SENDER,
      to: RECIPIENT,
      gas: "0x7b0c",
      value: "0xde0b6b3a7640000",
      input: "0x",
      maxFeePerGas: "0x870ab1a8",
      maxPriorityFeePerGas: "0x3b9aca00",
      accessList: [],
    });
    assert.equal(review.phase, "priced-preflight-evidence");
    assert.equal(review.confirmable, false);
    assert.equal(review.fee.kind, "eip1559");
    assert.equal(review.fee.maxBaseFeePerGas, 1_265_625_000n);
    assert.equal(review.fee.maxFeePerGas, 2_265_625_000n);
    assert.equal(review.unsignedTransaction.type, "eip1559");
    assert.match(review.unsignedTransaction.serialized, /^0x02[0-9a-f]+$/);
    assert.equal(review.evidence.simulation.succeeded, true);
    assert.equal(review.evidence.simulation.gasUsed, 21_000n);
    for (const value of [
      prepared,
      prepared.simulationCall,
      review,
      review.signer,
      review.chain,
      review.recipient,
      review.evidence,
      review.evidence.block,
      review.evidence.code,
      review.unsignedTransaction,
      review.risks,
    ]) {
      assert.equal(Object.isFrozen(value), true);
    }
  });

  test("strictly revalidates and rebuilds final priced evidence", () => {
    const review = finalReview();
    const canonical = revalidateNativeTransferPreflight(review);
    assert.deepEqual(canonical, review);
    assert.notEqual(canonical, review);
    for (const value of [
      canonical,
      canonical.signer,
      canonical.chain,
      canonical.evidence,
      canonical.evidence.block,
      canonical.evidence.simulation,
      canonical.unsignedTransaction,
      canonical.risks,
    ]) {
      assert.equal(Object.isFrozen(value), true);
    }
    let directReads = 0;
    const proxiedEvidence = new Proxy(review.evidence, {
      get() {
        directReads += 1;
        throw new Error("evidence was reread");
      },
    });
    const proxiedReview = new Proxy(
      { ...review, evidence: proxiedEvidence },
      {
        get() {
          directReads += 1;
          throw new Error("preflight was reread");
        },
      },
    );
    assert.deepEqual(revalidateNativeTransferPreflight(proxiedReview), review);
    assert.equal(directReads, 0);

    for (const forged of [
      { ...review, fingerprint: HASH_A },
      {
        ...review,
        evidence: {
          ...review.evidence,
          expiresAtMs: review.evidence.expiresAtMs - 1,
        },
      },
      {
        ...review,
        evidence: {
          ...review.evidence,
          block: { ...review.evidence.block, hash: HASH_A },
        },
      },
      {
        ...review,
        evidence: {
          ...review.evidence,
          balances: {
            ...review.evidence.balances,
            anchored: review.evidence.balances.anchored - 1n,
          },
        },
      },
      {
        ...review,
        gas: { ...review.gas, limit: review.gas.limit + 1n },
      },
      {
        ...review,
        fee:
          review.fee.kind === "eip1559"
            ? { ...review.fee, maxBaseFeePerGas: 1n }
            : review.fee,
      },
    ]) {
      assert.throws(() => revalidateNativeTransferPreflight(forged));
    }
  });

  test("binds an immutable user fee pair without changing native payload fields", () => {
    const input = feeEditedInput();
    const review = finalReview(input);
    assert.equal(review.evidence.feeEdit?.fees.policy, "user-override");
    assert.equal(
      review.fee.kind === "eip1559" && review.fee.maxFeePerGas,
      input.feeEdit?.fees.maxFeePerGas,
    );
    assert.equal(
      review.unsignedTransaction.type === "eip1559" &&
        review.unsignedTransaction.serialized,
      input.feeEdit?.edited.unsignedSerialized,
    );
    assert.deepEqual(revalidateNativeTransferPreflight(review), review);

    expectCode(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.FeeInvalid, () =>
      prepareNativeTransferPreflight({
        ...input,
        fee: {
          ...(input.fee as Extract<typeof input.fee, { kind: "eip1559" }>),
          maxFeePerGas: `0x${(input.feeEdit!.fees.maxFeePerGas + 1n).toString(16)}`,
        },
      }),
    );
  });

  test("derives a legacy transaction without inferring legacy from malformed EIP-1559 evidence", () => {
    const input = validInput();
    const legacy = {
      ...input,
      fee: { kind: "legacy" as const, gasPrice: "0x3b9aca00" },
    };
    const review = finalReview(legacy);
    assert.equal(review.fee.kind, "legacy");
    assert.equal(review.unsignedTransaction.type, "legacy");
    assert.match(review.unsignedTransaction.serialized, /^0x[0-9a-f]+$/);
    expectCode(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.FeeInvalid, () =>
      prepareNativeTransferPreflight({
        ...input,
        fee: {
          kind: "eip1559",
          nextBaseFeePerGas: "0x00",
          maxPriorityFeePerGas: "0x1",
          maxFeePerGas: "0x1",
        },
      }),
    );
  });

  test("rejects malformed quantities, code, and hashes at their evidence boundary", () => {
    const input = validInput();
    expectCode(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.BlockInvalid, () =>
      prepareNativeTransferPreflight({
        ...input,
        anchoredBlock: { ...input.anchoredBlock, number: "0x00" },
      }),
    );
    expectCode(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.BlockInvalid, () =>
      prepareNativeTransferPreflight({
        ...input,
        anchoredBlock: {
          ...input.anchoredBlock,
          number: "0x10000000000000000",
        },
      }),
    );
    expectCode(
      NATIVE_TRANSFER_PREFLIGHT_VALIDATION.ConfigFingerprintInvalid,
      () =>
        prepareNativeTransferPreflight({
          ...input,
          configFingerprint: HASH_A.toUpperCase(),
        }),
    );
    expectCode(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.CodeInvalid, () =>
      prepareNativeTransferPreflight({
        ...input,
        code: { sender: "0x", recipient: "0x0" },
      }),
    );
    assert.equal(
      classifyEvmCode(`0xef0100${"1".repeat(40)}`),
      "eip-7702-delegation",
    );
    assert.equal(classifyEvmCode("0x6000"), "contract");
    assert.equal(classifyEvmCode("0x"), "no-code");
  });

  test("binds reorg-sensitive identity and refuses mismatched pending nonce or simulation", () => {
    const input = validInput();
    const first = prepareNativeTransferPreflight(input);
    const changedBlock = prepareNativeTransferPreflight({
      ...input,
      anchoredBlock: { ...input.anchoredBlock, hash: HASH_A },
    });
    const changedConfig = prepareNativeTransferPreflight({
      ...input,
      configFingerprint: HASH_B,
    });
    assert.notEqual(first.fingerprint, changedBlock.fingerprint);
    assert.notEqual(first.fingerprint, changedConfig.fingerprint);
    expectCode(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.PendingNonceMismatch, () =>
      prepareNativeTransferPreflight({
        ...input,
        nonces: { anchored: "0x7", pending: "0x8" },
      }),
    );
    expectCode(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.SimulationInvalid, () =>
      createNativeTransferPreflight({
        prepared: first,
        simulation: {
          blockNumber: "0x64",
          blockHash: HASH_B,
          parentHash: HASH_B,
          gasUsed: "0x5208",
          callCount: 1,
          succeeded: true,
        },
        evaluatedAtMs: input.observedAtMs + 1,
      }),
    );
    expectCode(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.SimulationInvalid, () =>
      createNativeTransferPreflight({
        prepared: first,
        simulation: {
          blockNumber: "0x65",
          blockHash: HASH_A,
          parentHash: HASH_A,
          gasUsed: "0x5208",
          callCount: 1,
          succeeded: true,
        },
        evaluatedAtMs: input.observedAtMs + 1,
      }),
    );
    expectCode(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.SimulationInvalid, () =>
      createNativeTransferPreflight({
        prepared: first,
        simulation: {
          blockNumber: "0x65",
          blockHash: HASH_A,
          parentHash: HASH_B,
          gasUsed: "0x7b0d",
          callCount: 1,
          succeeded: true,
        },
        evaluatedAtMs: input.observedAtMs + 1,
      }),
    );
    expectCode(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.ExpiryInvalid, () =>
      createNativeTransferPreflight({
        prepared: first,
        simulation: {
          blockNumber: "0x65",
          blockHash: HASH_A,
          parentHash: HASH_B,
          gasUsed: "0x5208",
          callCount: 1,
          succeeded: true,
        },
        evaluatedAtMs: input.expiresAtMs,
      }),
    );
  });

  test("admits a zero-value transfer with explicit risk and exact fee-only cost", () => {
    const input = {
      ...validInput(),
      amount: { decimal: "0", baseUnits: 0n },
    };
    const prepared = prepareNativeTransferPreflight(input);
    const review = finalReview(input);

    assert.equal(prepared.simulationCall.value, "0x0");
    assert.equal(review.amount.baseUnits, 0n);
    assert.equal(review.maximumCost, review.maximumFee);
    assert.deepEqual(review.risks, ["zero-value"]);
    assert.deepEqual(revalidateNativeTransferPreflight(review), review);
  });

  test("fails closed for balance, sender code, unsupported fee semantics, and expiry", () => {
    const input = validInput();
    expectCode(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.InsufficientBalance, () =>
      prepareNativeTransferPreflight({
        ...input,
        balances: {
          anchored: "0xde0b6b3a7640000",
          pending: "0xde0b6b3a7640000",
        },
      }),
    );
    expectCode(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.SenderCodePresent, () =>
      prepareNativeTransferPreflight({
        ...input,
        code: { sender: "0x6000", recipient: "0x" },
      }),
    );
    expectCode(
      NATIVE_TRANSFER_PREFLIGHT_VALIDATION.AdditionalFeeUnsupported,
      () =>
        prepareNativeTransferPreflight({
          ...input,
          additionalFeeSemantics: "op-stack" as never,
        }),
    );
    expectCode(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.ExpiryInvalid, () =>
      prepareNativeTransferPreflight({
        ...input,
        expiresAtMs: input.observedAtMs + 60_001,
      }),
    );
  });

  test("records contract risk and refuses a tampered preparation", () => {
    const input = validInput();
    const review = finalReview({
      ...input,
      code: { sender: "0x", recipient: "0x6000" },
    });
    assert.deepEqual(review.risks, ["recipient-contract"]);
    const prepared = prepareNativeTransferPreflight(input);
    expectCode(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.PreparedInvalid, () =>
      createNativeTransferPreflight({
        prepared: { ...prepared, fingerprint: HASH_A },
        simulation: {
          blockNumber: "0x65",
          blockHash: HASH_A,
          parentHash: HASH_B,
          gasUsed: "0x5208",
          callCount: 1,
          succeeded: true,
        },
        evaluatedAtMs: input.observedAtMs + 1,
      }),
    );
  });

  test("exposes strict public quantity parsers", () => {
    assert.equal(parseCanonicalEthereumQuantity("0xffff"), 65_535n);
    assert.equal(
      parseCanonicalUint64Quantity("0xffffffffffffffff"),
      MAX_UINT64,
    );
    assert.throws(() => parseCanonicalEthereumQuantity("0X1"));
    assert.throws(() => parseCanonicalUint64Quantity("0x10000000000000000"));
  });

  test("derives the mainnet/Sepolia fee-history policy without app-side selection", () => {
    const feeHistory = {
      oldestBlock: "0x1",
      baseFeePerGas: Array.from(
        { length: 21 },
        (_, index) => `0x${(index + 1).toString(16)}`,
      ),
      baseFeePerBlobGas: Array.from({ length: 21 }, () => "0x1"),
      gasUsedRatio: Array.from({ length: 20 }, (_, index) =>
        index === 0 ? 0.01 : index === 1 ? 0.95 : 0.5,
      ),
      blobGasUsedRatio: Array.from({ length: 20 }, () => 0.25),
      reward: Array.from({ length: 20 }, (_, index) => [
        `0x${(index + 1).toString(16)}`,
        "0x0",
      ]),
    };
    const output = deriveEip1559FeeInput(feeHistory, "0x14", "0x14");
    assert.deepEqual(output, {
      kind: "eip1559",
      nextBaseFeePerGas: "0x15",
      maxPriorityFeePerGas: "0x10",
      maxFeePerGas: "0x2b",
    });
    const polygon = deriveEip1559FeeInput(
      feeHistory,
      "0x14",
      "0x14",
      "eip155:137",
    );
    assert.equal(BigInt(polygon.maxPriorityFeePerGas), 25_000_000_000n);
    assert.equal(BigInt(polygon.maxFeePerGas), 25_000_000_027n);
    const bscFeeHistory = {
      ...feeHistory,
      baseFeePerGas: Array.from({ length: 21 }, () => "0x0"),
    };
    assert.deepEqual(
      deriveEip1559FeeInput(bscFeeHistory, "0x14", "0x0", "eip155:56"),
      {
        kind: "eip1559",
        nextBaseFeePerGas: "0x0",
        maxPriorityFeePerGas: "0x10",
        maxFeePerGas: "0x10",
      },
    );
    assert.throws(() =>
      deriveEip1559FeeInput(feeHistory, "0x14", "0x14", "eip155:56"),
    );
    assert.throws(() =>
      deriveEip1559FeeInput(
        {
          oldestBlock: "0x1",
          baseFeePerGas: [],
          gasUsedRatio: [],
          reward: [],
        },
        "0x14",
        "0x14",
      ),
    );
    assert.throws(() =>
      deriveEip1559FeeInput(
        { ...feeHistory, blobGasUsedRatio: [1.1] },
        "0x14",
        "0x14",
      ),
    );
    assert.throws(() =>
      deriveEip1559FeeInput(
        { ...feeHistory, futureFeeField: [] },
        "0x14",
        "0x14",
      ),
    );
  });
});

const MAX_UINT64 = (1n << 64n) - 1n;
