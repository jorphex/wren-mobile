import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  decodeRlp,
  encodeRlp,
  keccak256,
  toUtf8Bytes,
  Transaction,
  Wallet,
} from "ethers";

import {
  createNativeTransferSigningRequest,
  NATIVE_TRANSFER_EXECUTION_VALIDATION,
  NativeTransferExecutionError,
  type NativeTransferSigningRequest,
  verifyNativeTransferSigningResult,
} from "./nativeTransferExecution";
import type { NativeTransferPreflight } from "./nativeTransferPreflight";
import { OP_STACK_GAS_PRICE_ORACLE } from "./opStackFee";

const PRIVATE_KEY =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const SIGNER = new Wallet(PRIVATE_KEY);
const RECIPIENT = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
const HASH_A = `0x${"a".repeat(64)}`;
const HASH_B = `0x${"b".repeat(64)}`;
const OPERATION_ID = `txop:${"1".repeat(32)}`;

function fingerprintFor(snapshot: NativeTransferPreflight): string {
  const fee =
    snapshot.fee.kind === "eip1559"
      ? [
          "eip1559",
          snapshot.fee.nextBaseFeePerGas,
          snapshot.fee.maxBaseFeePerGas,
          snapshot.fee.maxPriorityFeePerGas,
          snapshot.fee.maxFeePerGas,
        ]
      : ["legacy", snapshot.fee.gasPrice];
  const additionalFee = snapshot.evidence.additionalFee
    ? [
        snapshot.evidence.additionalFee.kind,
        snapshot.evidence.additionalFee.l1Fee.toString(),
        snapshot.evidence.additionalFee.oracle,
        snapshot.evidence.additionalFee.unsignedTransaction,
      ]
    : ["none", "0"];
  return keccak256(
    toUtf8Bytes(
      JSON.stringify([
        "wren-native-transfer-preflight-v1",
        snapshot.signer.id,
        snapshot.signer.type,
        snapshot.signer.address,
        snapshot.signer.vaultId,
        snapshot.signer.derivationPath,
        snapshot.chain.id,
        snapshot.chain.name,
        snapshot.chain.testnet,
        snapshot.chain.currency.symbol,
        snapshot.chain.currency.decimals,
        snapshot.recipient.address,
        snapshot.recipient.contact?.contactId ?? null,
        snapshot.recipient.contact?.label ?? null,
        snapshot.recipient.contact?.contactUpdatedAt ?? null,
        snapshot.amount.baseUnits.toString(),
        snapshot.evidence.configFingerprint,
        snapshot.evidence.block.number.toString(),
        snapshot.evidence.block.hash,
        snapshot.evidence.block.gasLimit.toString(),
        snapshot.evidence.balances.anchored.toString(),
        snapshot.evidence.balances.pending.toString(),
        snapshot.evidence.nonces.anchored.toString(),
        snapshot.evidence.nonces.pending.toString(),
        snapshot.evidence.code.sender.hash,
        snapshot.evidence.code.sender.classification,
        snapshot.evidence.code.recipient.hash,
        snapshot.evidence.code.recipient.classification,
        snapshot.gas.estimated.toString(),
        snapshot.gas.limit.toString(),
        fee.map(String),
        snapshot.maximumFee.toString(),
        snapshot.maximumCost.toString(),
        snapshot.unsignedTransaction.serialized,
        ...additionalFee,
        snapshot.evidence.observedAtMs,
        snapshot.evidence.expiresAtMs,
        [
          snapshot.evidence.simulation.blockNumber.toString(),
          snapshot.evidence.simulation.blockHash,
          snapshot.evidence.simulation.parentHash,
          snapshot.evidence.simulation.gasUsed.toString(),
          snapshot.evidence.simulation.callCount,
          snapshot.evidence.simulation.succeeded,
          snapshot.evidence.evaluatedAtMs,
        ],
      ]),
    ),
  );
}

function preflight(nowMs = Date.now()): NativeTransferPreflight {
  const unsignedSerialized = Transaction.from({
    type: 2,
    chainId: 1,
    nonce: 7,
    to: RECIPIENT,
    value: 1_000_000_000_000_000_000n,
    gasLimit: 31_500n,
    maxFeePerGas: 2_265_625_000n,
    maxPriorityFeePerGas: 1_000_000_000n,
    data: "0x",
    accessList: [],
  }).unsignedSerialized;
  const snapshot = {
    phase: "priced-preflight-evidence",
    confirmable: false,
    signer: {
      id: `local:${"1".repeat(32)}:${SIGNER.address.toLowerCase()}`,
      type: "private-key",
      address: SIGNER.address,
      vaultId: "1".repeat(32),
      derivationPath: null,
    },
    chain: {
      id: "eip155:1",
      name: "Mainnet",
      testnet: false,
      currency: { symbol: "ETH", decimals: 18 },
    },
    recipient: { address: RECIPIENT },
    amount: { baseUnits: 1_000_000_000_000_000_000n },
    evidence: {
      configFingerprint: HASH_A,
      additionalFeeSemantics: "none",
      block: { number: 100n, hash: HASH_B, gasLimit: 30_000_000n },
      balances: {
        anchored: 2_000_000_000_000_000_000n,
        pending: 2_000_000_000_000_000_000n,
      },
      nonces: { anchored: 7n, pending: 7n },
      code: {
        sender: { hash: keccak256("0x"), classification: "no-code" },
        recipient: { hash: keccak256("0x"), classification: "no-code" },
      },
      simulation: {
        blockNumber: 101n,
        blockHash: HASH_A,
        parentHash: HASH_B,
        gasUsed: 21_000n,
        callCount: 1,
        succeeded: true,
      },
      observedAtMs: nowMs,
      evaluatedAtMs: nowMs + 1,
      expiresAtMs: nowMs + 60_000,
    },
    gas: { estimated: 21_000n, limit: 31_500n },
    fee: {
      kind: "eip1559",
      nextBaseFeePerGas: 1_000_000_000n,
      maxBaseFeePerGas: 1_265_625_000n,
      maxPriorityFeePerGas: 1_000_000_000n,
      maxFeePerGas: 2_265_625_000n,
    },
    maximumFee: 71_367_187_500_000n,
    maximumCost: 1_000_071_367_187_500_000n,
    remainingBalance: 999_928_632_812_500_000n,
    unsignedTransaction: {
      type: "eip1559",
      chainId: 1n,
      nonce: 7n,
      to: RECIPIENT,
      value: 1_000_000_000_000_000_000n,
      gasLimit: 31_500n,
      maxFeePerGas: 2_265_625_000n,
      maxPriorityFeePerGas: 1_000_000_000n,
      data: "0x",
      serialized: unsignedSerialized,
    },
    risks: [],
    fingerprint: HASH_B,
  } satisfies NativeTransferPreflight;
  return { ...snapshot, fingerprint: fingerprintFor(snapshot) };
}

function request(nowMs = Date.now()): NativeTransferSigningRequest {
  return createNativeTransferSigningRequest(
    preflight(nowMs),
    OPERATION_ID,
    nowMs + 2,
  );
}

function basePreflight(nowMs = Date.now()): NativeTransferPreflight {
  const source = preflight(nowMs);
  if (source.unsignedTransaction.type !== "eip1559") {
    throw new Error("expected type-2 preflight");
  }
  const l1Fee = 123n;
  const unsignedSerialized = Transaction.from({
    type: 2,
    chainId: 8453,
    nonce: Number(source.unsignedTransaction.nonce),
    to: source.unsignedTransaction.to,
    value: source.unsignedTransaction.value,
    gasLimit: source.unsignedTransaction.gasLimit,
    maxFeePerGas: source.unsignedTransaction.maxFeePerGas,
    maxPriorityFeePerGas: source.unsignedTransaction.maxPriorityFeePerGas,
    data: "0x",
    accessList: [],
  }).unsignedSerialized as `0x02${string}`;
  const snapshot = {
    ...source,
    chain: { ...source.chain, id: "eip155:8453", name: "Base" },
    evidence: {
      ...source.evidence,
      additionalFeeSemantics: "op-stack-l1-fee",
      additionalFee: {
        kind: "op-stack-l1-fee",
        l1Fee,
        oracle: OP_STACK_GAS_PRICE_ORACLE,
        unsignedTransaction: unsignedSerialized,
      },
    },
    maximumCost: source.maximumCost + l1Fee,
    remainingBalance: source.remainingBalance - l1Fee,
    unsignedTransaction: {
      ...source.unsignedTransaction,
      chainId: 8453n,
      serialized: unsignedSerialized,
    },
    fingerprint: HASH_A,
  } satisfies NativeTransferPreflight;
  return { ...snapshot, fingerprint: fingerprintFor(snapshot) };
}

async function signedRaw(
  reviewed: NativeTransferSigningRequest,
  changes: Record<string, unknown> = {},
  wallet: Pick<Wallet, "signTransaction"> = SIGNER,
): Promise<string> {
  const transaction = reviewed.transaction;
  return wallet.signTransaction({
    type: 2,
    chainId: BigInt(transaction.chainId),
    nonce: Number(transaction.nonce),
    to: transaction.to,
    value: BigInt(transaction.value),
    gasLimit: BigInt(transaction.gasLimit),
    maxFeePerGas: BigInt(transaction.maxFeePerGas),
    maxPriorityFeePerGas: BigInt(transaction.maxPriorityFeePerGas),
    data: "0x",
    accessList: [],
    ...changes,
  });
}

function rlpQuantity(value: bigint): string {
  if (value === 0n) return "0x";
  const hex = value.toString(16);
  return `0x${hex.length % 2 === 0 ? hex : `0${hex}`}`;
}

function forgedRequest(
  reviewed: NativeTransferSigningRequest,
  changes: Readonly<{
    nonce?: bigint;
    to?: string;
    value?: bigint;
    gasLimit?: bigint;
    maxFeePerGas?: bigint;
    maxPriorityFeePerGas?: bigint;
  }>,
): NativeTransferSigningRequest {
  const transaction = reviewed.transaction;
  const nonce = changes.nonce ?? BigInt(transaction.nonce);
  const to = changes.to ?? transaction.to;
  const value = changes.value ?? BigInt(transaction.value);
  const gasLimit = changes.gasLimit ?? BigInt(transaction.gasLimit);
  const maxFeePerGas = changes.maxFeePerGas ?? BigInt(transaction.maxFeePerGas);
  const maxPriorityFeePerGas =
    changes.maxPriorityFeePerGas ?? BigInt(transaction.maxPriorityFeePerGas);
  const unsignedSerialized = `0x02${encodeRlp([
    rlpQuantity(BigInt(transaction.chainId)),
    rlpQuantity(nonce),
    rlpQuantity(maxPriorityFeePerGas),
    rlpQuantity(maxFeePerGas),
    rlpQuantity(gasLimit),
    to,
    rlpQuantity(value),
    "0x",
    [],
  ]).slice(2)}`;
  return {
    ...reviewed,
    recipient: { address: to },
    transaction: {
      ...transaction,
      nonce: nonce.toString(),
      to,
      value: value.toString(),
      gasLimit: gasLimit.toString(),
      maxFeePerGas: maxFeePerGas.toString(),
      maxPriorityFeePerGas: maxPriorityFeePerGas.toString(),
      accessList: Object.freeze([]),
      unsignedSerialized,
    },
  };
}

function expectCode(code: string, operation: () => unknown): void {
  assert.throws(
    operation,
    (error) =>
      error instanceof NativeTransferExecutionError && error.code === code,
  );
}

describe("native transfer execution boundary", () => {
  test("preserves exact Base L1 fee evidence through protected signing", async () => {
    const nowMs = Date.now();
    const created = createNativeTransferSigningRequest(
      basePreflight(nowMs),
      OPERATION_ID,
      nowMs + 2,
    );

    assert.equal(created.chain.id, "eip155:8453");
    assert.deepEqual(created.reviewEvidence.additionalFee, {
      kind: "op-stack-l1-fee",
      l1Fee: "123",
      oracle: OP_STACK_GAS_PRICE_ORACLE,
      unsignedTransaction: created.transaction.unsignedSerialized,
    });
    const rawTransaction = await signedRaw(created);
    const authorization = verifyNativeTransferSigningResult(created, {
      outcome: "signed",
      identity: OPERATION_ID,
      rawTransaction,
    });
    assert.equal(authorization.outcome, "signed");
    assert.equal(Transaction.from(rawTransaction).chainId, 8453n);

    expectCode(NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidRequest, () =>
      verifyNativeTransferSigningResult(
        {
          ...created,
          reviewEvidence: {
            ...created.reviewEvidence,
            additionalFee: {
              ...created.reviewEvidence.additionalFee!,
              unsignedTransaction: "0x02c0",
            },
          },
        },
        { outcome: "rejected", identity: OPERATION_ID },
      ),
    );
  });

  test("creates exact deeply frozen public type-2 signing provenance", () => {
    const created = request();
    assert.deepEqual(Object.keys(created), [
      "kind",
      "phase",
      "confirmable",
      "operationId",
      "signer",
      "chain",
      "recipient",
      "transaction",
      "reviewEvidence",
      "preflightFingerprint",
      "configFingerprint",
      "evidenceExpiresAtMs",
      "createdAtMs",
    ]);
    assert.equal(created.kind, "nativeTransfer");
    assert.equal(created.phase, "native-transfer-signing-request");
    assert.equal(created.confirmable, false);
    assert.equal(created.operationId, OPERATION_ID);
    assert.equal(created.signer.address, SIGNER.address);
    assert.equal(created.transaction.type, "eip1559");
    assert.equal(created.transaction.chainId, "1");
    assert.equal(created.transaction.data, "0x");
    assert.deepEqual(created.transaction.accessList, []);
    assert.deepEqual(created.reviewEvidence, {
      availableBalance: "2000000000000000000",
      simulation: {
        blockNumber: "101",
        gasUsed: "21000",
        succeeded: true,
      },
      recipientCode: "no-code",
    });
    assert.doesNotThrow(() => JSON.stringify(created));
    assert.equal(
      Object.hasOwn(created, "digest") ||
        Object.hasOwn(created, "broadcastable") ||
        Object.hasOwn(created, "displayVerdict") ||
        Object.hasOwn(created.reviewEvidence, "remainingBalance") ||
        Object.hasOwn(created.reviewEvidence, "maximumCost") ||
        Object.hasOwn(created.reviewEvidence, "risks"),
      false,
    );
    for (const value of [
      created,
      created.signer,
      created.chain,
      created.chain.currency,
      created.recipient,
      created.transaction,
      created.transaction.accessList,
      created.reviewEvidence,
      created.reviewEvidence.simulation,
    ]) {
      assert.equal(Object.isFrozen(value), true);
    }
  });

  test("rejects invalid operation identity, time, stale evidence, and legacy preflight", () => {
    const nowMs = Date.now();
    const evidence = preflight(nowMs);
    expectCode(NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidOperationId, () =>
      createNativeTransferSigningRequest(evidence, "txop:ABC", nowMs + 2),
    );
    expectCode(NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidCurrentTime, () =>
      createNativeTransferSigningRequest(evidence, OPERATION_ID, 1.5),
    );
    expectCode(NATIVE_TRANSFER_EXECUTION_VALIDATION.ExpiredEvidence, () =>
      createNativeTransferSigningRequest(
        evidence,
        OPERATION_ID,
        evidence.evidence.expiresAtMs,
      ),
    );

    const legacyDraft = {
      ...evidence,
      fee: { kind: "legacy" as const, gasPrice: 1_000_000_000n },
      maximumFee: 31_500_000_000_000n,
      maximumCost: 1_000_031_500_000_000_000n,
      remainingBalance: 999_968_500_000_000_000n,
      unsignedTransaction: {
        type: "legacy" as const,
        chainId: 1n,
        nonce: 7n,
        to: RECIPIENT,
        value: 1_000_000_000_000_000_000n,
        gasLimit: 31_500n,
        gasPrice: 1_000_000_000n,
        data: "0x" as const,
        serialized: Transaction.from({
          type: 0,
          chainId: 1,
          nonce: 7,
          to: RECIPIENT,
          value: 1_000_000_000_000_000_000n,
          gasLimit: 31_500n,
          gasPrice: 1_000_000_000n,
          data: "0x",
        }).unsignedSerialized,
      },
    } as NativeTransferPreflight;
    const legacy = {
      ...legacyDraft,
      fingerprint: fingerprintFor(legacyDraft),
    } as NativeTransferPreflight;
    expectCode(
      NATIVE_TRANSFER_EXECUTION_VALIDATION.UnsupportedTransaction,
      () => createNativeTransferSigningRequest(legacy, OPERATION_ID, nowMs + 2),
    );
  });

  test("verifies canonical signed bytes locally without granting broadcast authority", async () => {
    const reviewed = request();
    const rawTransaction = await signedRaw(reviewed);
    const authorization = verifyNativeTransferSigningResult(reviewed, {
      outcome: "signed",
      identity: OPERATION_ID,
      rawTransaction,
    });
    assert.deepEqual(authorization, {
      outcome: "signed",
      phase: "signed-transaction-evidence",
      broadcastable: false,
      operationId: OPERATION_ID,
      identity: OPERATION_ID,
      rawTransaction,
      transactionHash: keccak256(rawTransaction),
      preflightFingerprint: reviewed.preflightFingerprint,
      evidenceExpiresAtMs: reviewed.evidenceExpiresAtMs,
    });
    assert.equal(Object.isFrozen(authorization), true);
    assert.equal(Transaction.from(rawTransaction).from, SIGNER.address);
  });

  test("verifies a canonical zero-value transfer", async () => {
    const reviewed = forgedRequest(request(), { value: 0n });
    const rawTransaction = await signedRaw(reviewed);
    const authorization = verifyNativeTransferSigningResult(reviewed, {
      outcome: "signed",
      identity: OPERATION_ID,
      rawTransaction,
    });
    assert.equal(authorization.outcome, "signed");
    assert.equal(Transaction.from(rawTransaction).value, 0n);
  });

  test("accepts only exact frozen terminal evidence", () => {
    const reviewed = request();
    for (const outcome of ["rejected", "expired", "interrupted"] as const) {
      const terminal = verifyNativeTransferSigningResult(reviewed, {
        outcome,
        identity: OPERATION_ID,
      });
      assert.deepEqual(terminal, { outcome, identity: OPERATION_ID });
      assert.equal(Object.isFrozen(terminal), true);
    }
    expectCode(NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidResultShape, () =>
      verifyNativeTransferSigningResult(reviewed, {
        outcome: "expired",
        identity: OPERATION_ID,
        rawTransaction: "0x02",
      }),
    );
  });

  test("rejects every reviewed transaction field mismatch and the wrong signer", async () => {
    const reviewed = request();
    const mismatches: readonly Record<string, unknown>[] = [
      { chainId: 2n },
      { nonce: Number(reviewed.transaction.nonce) + 1 },
      { to: SIGNER.address },
      { value: BigInt(reviewed.transaction.value) + 1n },
      { gasLimit: BigInt(reviewed.transaction.gasLimit) + 1n },
      { maxFeePerGas: BigInt(reviewed.transaction.maxFeePerGas) + 1n },
      {
        maxPriorityFeePerGas:
          BigInt(reviewed.transaction.maxPriorityFeePerGas) + 1n,
      },
      { data: "0x01" },
      { accessList: [{ address: RECIPIENT, storageKeys: [] }] },
    ];
    for (const changes of mismatches) {
      const rawTransaction = await signedRaw(reviewed, changes);
      expectCode(NATIVE_TRANSFER_EXECUTION_VALIDATION.TransactionMismatch, () =>
        verifyNativeTransferSigningResult(reviewed, {
          outcome: "signed",
          identity: OPERATION_ID,
          rawTransaction,
        }),
      );
    }

    const wrongWallet = Wallet.createRandom();
    const rawTransaction = await signedRaw(reviewed, {}, wrongWallet);
    expectCode(NATIVE_TRANSFER_EXECUTION_VALIDATION.SignerMismatch, () =>
      verifyNativeTransferSigningResult(reviewed, {
        outcome: "signed",
        identity: OPERATION_ID,
        rawTransaction,
      }),
    );
  });

  test("rejects malformed, noncanonical, high-S, legacy, and type-1 bytes", async () => {
    const reviewed = request();
    const canonical = await signedRaw(reviewed);
    for (const rawTransaction of [
      "0x02",
      canonical.toUpperCase(),
      `0x02${"aa".repeat(1_025)}`,
    ]) {
      expectCode(
        NATIVE_TRANSFER_EXECUTION_VALIDATION.RawTransactionInvalid,
        () =>
          verifyNativeTransferSigningResult(reviewed, {
            outcome: "signed",
            identity: OPERATION_ID,
            rawTransaction,
          }),
      );
    }

    const fields = decodeRlp(`0x${canonical.slice(4)}`);
    assert.equal(Array.isArray(fields), true);
    const highSFields = [...(fields as string[])];
    const curveOrder =
      0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
    const originalS = BigInt(highSFields[11]!);
    highSFields[11] = `0x${(curveOrder - originalS).toString(16)}`;
    highSFields[9] = highSFields[9] === "0x" ? "0x01" : "0x";
    const highS = `0x02${encodeRlp(highSFields).slice(2)}`;
    expectCode(NATIVE_TRANSFER_EXECUTION_VALIDATION.SignatureInvalid, () =>
      verifyNativeTransferSigningResult(reviewed, {
        outcome: "signed",
        identity: OPERATION_ID,
        rawTransaction: highS,
      }),
    );

    const noncanonicalFields = [...(fields as string[])];
    noncanonicalFields[1] = "0x0007";
    const noncanonical = `0x02${encodeRlp(noncanonicalFields).slice(2)}`;
    expectCode(NATIVE_TRANSFER_EXECUTION_VALIDATION.RawTransactionInvalid, () =>
      verifyNativeTransferSigningResult(reviewed, {
        outcome: "signed",
        identity: OPERATION_ID,
        rawTransaction: noncanonical,
      }),
    );

    const base = {
      chainId: 1,
      nonce: 7,
      to: RECIPIENT,
      value: 1_000_000_000_000_000_000n,
      gasLimit: 31_500n,
      gasPrice: 1_000_000_000n,
      data: "0x",
    };
    for (const rawTransaction of [
      await SIGNER.signTransaction({ type: 0, ...base }),
      await SIGNER.signTransaction({ type: 1, ...base, accessList: [] }),
    ]) {
      expectCode(
        NATIVE_TRANSFER_EXECUTION_VALIDATION.RawTransactionInvalid,
        () =>
          verifyNativeTransferSigningResult(reviewed, {
            outcome: "signed",
            identity: OPERATION_ID,
            rawTransaction,
          }),
      );
    }
  });

  test("rejects stale requests, wrong identity, extras, accessors, prototypes, and symbols", async () => {
    const reviewed = request();
    const rawTransaction = await signedRaw(reviewed);
    const signed = {
      outcome: "signed",
      identity: OPERATION_ID,
      rawTransaction,
    };
    expectCode(NATIVE_TRANSFER_EXECUTION_VALIDATION.IdentityMismatch, () =>
      verifyNativeTransferSigningResult(reviewed, {
        ...signed,
        identity: `txop:${"2".repeat(32)}`,
      }),
    );
    for (const candidate of [
      { ...signed, extra: true },
      Object.assign(Object.create({}), signed),
      Object.assign({ ...signed }, { [Symbol("extra")]: true }),
    ]) {
      expectCode(NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidResultShape, () =>
        verifyNativeTransferSigningResult(reviewed, candidate),
      );
    }
    let accessed = false;
    const accessor = {
      get outcome() {
        accessed = true;
        return "signed";
      },
      identity: OPERATION_ID,
      rawTransaction,
    };
    expectCode(NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidResultShape, () =>
      verifyNativeTransferSigningResult(reviewed, accessor),
    );
    assert.equal(accessed, false);

    const stale = {
      ...reviewed,
      createdAtMs: 1,
      evidenceExpiresAtMs: 2,
    };
    for (const outcome of ["rejected", "expired", "interrupted"] as const) {
      assert.deepEqual(
        verifyNativeTransferSigningResult(stale, {
          outcome,
          identity: OPERATION_ID,
        }),
        { outcome, identity: OPERATION_ID },
      );
    }
    expectCode(NATIVE_TRANSFER_EXECUTION_VALIDATION.RequestExpired, () =>
      verifyNativeTransferSigningResult(stale, signed),
    );
  });

  test("captures request data properties once and never rereads a Proxy", async () => {
    const reviewed = request();
    const rawTransaction = await signedRaw(reviewed);
    let directReads = 0;
    const guardedSigner = new Proxy(reviewed.signer, {
      get() {
        directReads += 1;
        throw new Error("request signer was reread");
      },
    });
    const guardedRequest = new Proxy(
      { ...reviewed, signer: guardedSigner },
      {
        get() {
          directReads += 1;
          throw new Error("request root was reread");
        },
      },
    );
    const verified = verifyNativeTransferSigningResult(guardedRequest, {
      outcome: "signed",
      identity: OPERATION_ID,
      rawTransaction,
    });
    assert.equal(verified.outcome, "signed");
    assert.equal(directReads, 0);
  });

  test("rejects forged type-2 requests outside preflight and outbox bounds", async () => {
    const reviewed = request();
    const rawTransaction = await signedRaw(reviewed);
    const zeroAddress = "0x0000000000000000000000000000000000000000";
    const forged = [
      forgedRequest(reviewed, { to: zeroAddress }),
      forgedRequest(reviewed, { gasLimit: 0n }),
      forgedRequest(reviewed, { gasLimit: 12_500_001n }),
      forgedRequest(reviewed, { maxFeePerGas: 9_999_000_000_001n }),
      forgedRequest(reviewed, {
        maxFeePerGas: 1_000_000_000n,
        maxPriorityFeePerGas: 1_000_000_001n,
      }),
      forgedRequest(reviewed, {
        nonce: BigInt(Number.MAX_SAFE_INTEGER) + 1n,
      }),
    ];
    for (const candidate of forged) {
      expectCode(NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidRequest, () =>
        verifyNativeTransferSigningResult(candidate, {
          outcome: "signed",
          identity: OPERATION_ID,
          rawTransaction,
        }),
      );
    }

    const millionDigitNonce = {
      ...reviewed,
      transaction: {
        ...reviewed.transaction,
        nonce: "9".repeat(1_000_000),
      },
    };
    const oversizedUnsigned = {
      ...reviewed,
      transaction: {
        ...reviewed.transaction,
        unsignedSerialized: `0x02${"aa".repeat(1_025)}`,
      },
    };
    for (const candidate of [millionDigitNonce, oversizedUnsigned]) {
      expectCode(NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidRequest, () =>
        verifyNativeTransferSigningResult(candidate, {
          outcome: "signed",
          identity: OPERATION_ID,
          rawTransaction,
        }),
      );
    }
  });

  test("rejects malformed or contradictory native review evidence", async () => {
    const reviewed = request();
    const rawTransaction = await signedRaw(reviewed);
    const evidence = reviewed.reviewEvidence;
    const forgedEvidence: readonly unknown[] = [
      { ...evidence, extra: true },
      { ...evidence, availableBalance: "9".repeat(1_000_000) },
      { ...evidence, availableBalance: reviewed.transaction.value },
      {
        ...evidence,
        simulation: {
          ...evidence.simulation,
          blockNumber: (1n << 64n).toString(),
        },
      },
      {
        ...evidence,
        simulation: { ...evidence.simulation, gasUsed: "0" },
      },
      {
        ...evidence,
        simulation: {
          ...evidence.simulation,
          gasUsed: (BigInt(reviewed.transaction.gasLimit) + 1n).toString(),
        },
      },
      {
        ...evidence,
        simulation: { ...evidence.simulation, succeeded: false },
      },
      { ...evidence, recipientCode: "unknown" },
    ];
    for (const reviewEvidence of forgedEvidence) {
      const candidate = { ...reviewed, reviewEvidence };
      expectCode(NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidRequest, () =>
        verifyNativeTransferSigningResult(
          candidate as NativeTransferSigningRequest,
          {
            outcome: "signed",
            identity: OPERATION_ID,
            rawTransaction,
          },
        ),
      );
    }
  });
});
