import assert from "node:assert/strict";
import { MAX_CONTRACT_CALL_DATA_BYTES } from "./contractCallLimits";
import { describe, test } from "node:test";

import {
  hashAuthorization,
  keccak256,
  Transaction,
  Wallet,
  ZeroAddress,
} from "ethers";

import {
  createTransactionActivity,
  parseTransactionBlockEvidence,
  parseTransactionHashObservation,
  parseTransactionReceiptEvidence,
  reconcileTransactionActivity,
  revalidateTransactionActivity,
  TRANSACTION_ACTIVITY_VALIDATION,
  TransactionActivityError,
  type TransactionActivity,
  type TransactionActivityReconciliationInput,
  type TransactionActivitySource,
  type TransactionActivitySourceState,
} from "./transactionActivity";

const signer = new Wallet(
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
);
const recipient = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
const unsignedTransaction = Transaction.from({
  type: 2,
  chainId: 1,
  nonce: 7,
  to: recipient,
  value: 123n,
  gasLimit: 21_000n,
  maxFeePerGas: 2_000_000_000n,
  maxPriorityFeePerGas: 1_000_000_000n,
  data: "0x",
  accessList: [],
}).unsignedSerialized;
const signedTransaction = Transaction.from(unsignedTransaction);
signedTransaction.signature = signer.signingKey.sign(
  signedTransaction.unsignedHash,
);
const rawTransaction = signedTransaction.serialized;
const transactionHash = keccak256(rawTransaction);
const contractCallUnsigned = Transaction.from({
  type: 2,
  chainId: 1,
  nonce: 8,
  to: recipient,
  value: 0n,
  gasLimit: 50_000n,
  maxFeePerGas: 2_000_000_000n,
  maxPriorityFeePerGas: 1_000_000_000n,
  data: "0x1234",
  accessList: [],
}).unsignedSerialized;
const contractCallTransaction = Transaction.from(contractCallUnsigned);
contractCallTransaction.signature = signer.signingKey.sign(
  contractCallTransaction.unsignedHash,
);
const contractCallRaw = contractCallTransaction.serialized;
const contractCallHash = keccak256(contractCallRaw);
const revocationAuthorization = {
  address: ZeroAddress,
  chainId: 1n,
  nonce: 8n,
};
const revocationTransaction = Transaction.from({
  type: 4,
  chainId: 1n,
  nonce: 7,
  to: signer.address,
  value: 0n,
  data: "0x",
  gasLimit: 55_000n,
  maxFeePerGas: 2_000_000_000n,
  maxPriorityFeePerGas: 1_000_000_000n,
  accessList: [],
  authorizationList: [
    {
      ...revocationAuthorization,
      signature: signer.signingKey.sign(
        hashAuthorization(revocationAuthorization),
      ),
    },
  ],
});
revocationTransaction.signature = signer.signingKey.sign(
  revocationTransaction.unsignedHash,
);
const revocationRaw = revocationTransaction.serialized;
const revocationHash = revocationTransaction.hash;
const receiptBlockHash = `0x${"33".repeat(32)}`;
const latestBlockHash = `0x${"44".repeat(32)}`;

function operation(
  state: TransactionActivitySourceState = "submitted",
): TransactionActivitySource {
  const signed = !["reviewing", "interrupted"].includes(state);
  return {
    operationId: `txop:${"11".repeat(16)}`,
    profile: "native-transfer-type2-v1",
    chainId: "eip155:1",
    signerAddress: signer.address,
    state,
    rawTransaction: signed ? rawTransaction : null,
    transactionHash: signed ? transactionHash : null,
    createdAt: 10,
    updatedAt: 20,
  };
}

function receipt(status: "0x0" | "0x1" = "0x1") {
  return {
    transactionHash,
    blockHash: receiptBlockHash,
    blockNumber: "0x5",
    status,
    gasUsed: "0x5208",
  };
}

function block(number: string, hash: string) {
  return { number, hash, baseFeePerGas: "0x1" };
}

function observation(
  overrides: Partial<TransactionActivityReconciliationInput> = {},
): TransactionActivityReconciliationInput {
  return {
    receipt: receipt(),
    receiptBlock: block("0x5", receiptBlockHash),
    latestBlock: block("0x5", latestBlockHash),
    transaction: null,
    observedAt: 30,
    ...overrides,
  };
}

function expectCode(code: string, action: () => unknown): void {
  assert.throws(action, (error) => {
    assert.ok(error instanceof TransactionActivityError);
    assert.equal(error.code, code);
    return true;
  });
}

describe("transaction activity domain", () => {
  test("maps every durable outbox state without exposing review history", () => {
    assert.equal(createTransactionActivity(operation("reviewing")), null);
    assert.equal(createTransactionActivity(operation("interrupted")), null);
    assert.equal(
      createTransactionActivity(operation("signed"))?.status,
      "signed",
    );
    assert.equal(
      createTransactionActivity(operation("submitting"))?.status,
      "uncertain",
    );
    assert.equal(
      createTransactionActivity(operation("submission-uncertain"))?.status,
      "uncertain",
    );
    assert.equal(
      createTransactionActivity(operation("submitted"))?.status,
      "submitted",
    );
  });

  test("derives a deeply frozen privacy-minimal projection from local signed bytes", () => {
    const activity = createTransactionActivity(operation());
    assert.ok(activity);
    assert.deepEqual(activity, {
      kind: "native-transfer",
      operationId: `txop:${"11".repeat(16)}`,
      chainId: "eip155:1",
      from: signer.address,
      to: recipient,
      valueBaseUnits: 123n,
      nonce: 7n,
      transactionHash,
      createdAt: 10,
      updatedAt: 20,
      status: "submitted",
      confirmations: null,
      receipt: null,
      reorged: false,
    });
    assert.equal(Object.isFrozen(activity), true);
    const keys = Reflect.ownKeys(activity);
    for (const forbidden of [
      "rawTransaction",
      "unsignedTransaction",
      "signerId",
      "vaultId",
      "configFingerprint",
      "preflightFingerprint",
      "contact",
      "rpcUrl",
      "error",
    ]) {
      assert.equal(keys.includes(forbidden), false);
    }
  });

  test("keeps a zero-value native transfer visible in Activity", () => {
    const zeroTransaction = Transaction.from({
      type: 2,
      chainId: 1,
      nonce: 8,
      to: recipient,
      value: 0n,
      gasLimit: 21_000n,
      maxFeePerGas: 2_000_000_000n,
      maxPriorityFeePerGas: 1_000_000_000n,
      data: "0x",
      accessList: [],
    });
    zeroTransaction.signature = signer.signingKey.sign(
      zeroTransaction.unsignedHash,
    );
    const activity = createTransactionActivity({
      ...operation(),
      rawTransaction: zeroTransaction.serialized,
      transactionHash: keccak256(zeroTransaction.serialized),
    });
    assert.ok(activity);
    assert.equal(activity.kind, "native-transfer");
    assert.equal(activity.valueBaseUnits, 0n);
  });

  test("keeps a zero-value ERC-20 transfer visible in Activity", () => {
    const data =
      `0xa9059cbb${recipient.slice(2).toLowerCase().padStart(64, "0")}${"0".repeat(64)}` as const;
    const transaction = Transaction.from({
      type: 2,
      chainId: 1,
      nonce: 8,
      to: recipient,
      value: 0n,
      gasLimit: 50_000n,
      maxFeePerGas: 2_000_000_000n,
      maxPriorityFeePerGas: 1_000_000_000n,
      data,
      accessList: [],
    });
    transaction.signature = signer.signingKey.sign(transaction.unsignedHash);
    const activity = createTransactionActivity({
      ...operation(),
      profile: "erc20-transfer-type2-v1",
      rawTransaction: transaction.serialized,
      transactionHash: keccak256(transaction.serialized),
    });
    assert.ok(activity);
    assert.equal(activity.kind, "erc20-transfer");
    assert.equal(activity.valueBaseUnits, 0n);
  });

  test("projects contract-call activity from the profile-bound local bytes", () => {
    const activity = createTransactionActivity({
      ...operation(),
      profile: "single-contract-call-type2-v1",
      rawTransaction: contractCallRaw,
      transactionHash: contractCallHash,
    });
    assert.ok(activity);
    assert.equal(activity.kind, "contract-call");
    assert.equal(activity.valueBaseUnits, 0n);
    assert.equal(activity.nonce, 8n);
    assert.equal(activity.transactionHash, contractCallHash);
    assert.equal(Reflect.ownKeys(activity).includes("data"), false);
  });

  test("keeps a fixed-catalog Earn step distinct from a generic contract call", () => {
    const activity = createTransactionActivity({
      ...operation(),
      profile: "earn-workflow-contract-call-type2-v1",
      rawTransaction: contractCallRaw,
      transactionHash: contractCallHash,
    });
    assert.ok(activity);
    assert.equal(activity.kind, "earn-workflow-step");
    assert.equal(activity.valueBaseUnits, 0n);
    assert.equal(activity.transactionHash, contractCallHash);
    assert.equal(Reflect.ownKeys(activity).includes("data"), false);
  });

  test("projects a dedicated EIP-7702 self-revocation without authorization details", () => {
    const activity = createTransactionActivity({
      ...operation(),
      profile: "eip7702-self-revocation-type4-v1",
      rawTransaction: revocationRaw,
      transactionHash: revocationHash,
    });
    assert.ok(activity);
    assert.equal(activity.kind, "eip7702-revocation");
    assert.equal(activity.from, signer.address);
    assert.equal(activity.to, signer.address);
    assert.equal(activity.valueBaseUnits, 0n);
    assert.equal(activity.transactionHash, revocationHash);
    assert.equal(
      Reflect.ownKeys(activity).includes("authorizationList"),
      false,
    );
  });

  test("revalidates activity into a newly owned deeply frozen snapshot", () => {
    const base = createTransactionActivity(operation());
    assert.ok(base);
    const confirmed = reconcileTransactionActivity(base, observation());
    const validated = revalidateTransactionActivity(confirmed);
    assert.deepEqual(validated, confirmed);
    assert.notEqual(validated, confirmed);
    assert.notEqual(validated.receipt, confirmed.receipt);
    assert.equal(Object.isFrozen(validated), true);
    assert.equal(Object.isFrozen(validated.receipt), true);
  });

  test("captures activity proxies without value reads and rejects accessors", () => {
    const base = createTransactionActivity(operation());
    assert.ok(base);
    const proxy = new Proxy(base, {
      get() {
        throw new Error("ordinary property reads are forbidden");
      },
    });
    const validated = revalidateTransactionActivity(proxy);
    assert.deepEqual(validated, base);
    assert.notEqual(validated, base);

    const accessor = { ...base } as Record<string, unknown>;
    Object.defineProperty(accessor, "status", {
      enumerable: true,
      get: () => "confirmed",
    });
    expectCode(TRANSACTION_ACTIVITY_VALIDATION.InvalidActivity, () =>
      revalidateTransactionActivity(accessor),
    );
  });

  test("rejects forged status and receipt lifecycle combinations", () => {
    const base = createTransactionActivity(operation());
    assert.ok(base);
    expectCode(TRANSACTION_ACTIVITY_VALIDATION.InvalidActivity, () =>
      revalidateTransactionActivity({ ...base, status: "confirmed" }),
    );
    expectCode(TRANSACTION_ACTIVITY_VALIDATION.InvalidActivity, () =>
      revalidateTransactionActivity({
        ...base,
        receipt: {
          transactionHash,
          blockHash: receiptBlockHash,
          blockNumber: "0x5",
          status: 1,
        },
      }),
    );
    expectCode(TRANSACTION_ACTIVITY_VALIDATION.InvalidActivity, () =>
      revalidateTransactionActivity({
        ...base,
        status: "confirmed",
        confirmations: 1n,
        receipt: {
          transactionHash,
          blockHash: receiptBlockHash,
          blockNumber: "0x5",
          status: 1,
          logs: [],
        },
      }),
    );
  });

  test("captures an exact outbox proxy without invoking value getters", () => {
    const source = operation();
    const proxy = new Proxy(source, {
      get() {
        throw new Error("ordinary property reads are forbidden");
      },
    });
    assert.equal(
      createTransactionActivity(proxy)?.transactionHash,
      transactionHash,
    );

    const accessor = { ...source } as Record<string, unknown>;
    Object.defineProperty(accessor, "hash", {
      enumerable: true,
      get: () => transactionHash,
    });
    expectCode(TRANSACTION_ACTIVITY_VALIDATION.InvalidOperation, () =>
      createTransactionActivity(accessor),
    );
  });

  test("independently rejects source hashes and signed bytes outside the native-transfer profile", () => {
    expectCode(TRANSACTION_ACTIVITY_VALIDATION.InvalidOperation, () =>
      createTransactionActivity({
        ...operation(),
        transactionHash: `0x${"55".repeat(32)}`,
      }),
    );

    const calldataUnsigned = Transaction.from({
      type: 2,
      chainId: 1,
      nonce: 7,
      to: recipient,
      value: 123n,
      gasLimit: 21_000n,
      maxFeePerGas: 2_000_000_000n,
      maxPriorityFeePerGas: 1_000_000_000n,
      data: "0x12",
      accessList: [],
    }).unsignedSerialized;
    const calldataTransaction = Transaction.from(calldataUnsigned);
    calldataTransaction.signature = signer.signingKey.sign(
      calldataTransaction.unsignedHash,
    );
    expectCode(TRANSACTION_ACTIVITY_VALIDATION.InvalidOperation, () =>
      createTransactionActivity({
        ...operation(),
        rawTransaction: calldataTransaction.serialized,
        transactionHash: keccak256(calldataTransaction.serialized),
      }),
    );

    const oversizedCall = Transaction.from({
      type: 2,
      chainId: 1,
      nonce: 9,
      to: recipient,
      value: 0n,
      gasLimit: 50_000n,
      maxFeePerGas: 2_000_000_000n,
      maxPriorityFeePerGas: 1_000_000_000n,
      data: `0x${"aa".repeat(MAX_CONTRACT_CALL_DATA_BYTES + 1)}`,
      accessList: [],
    });
    oversizedCall.signature = signer.signingKey.sign(
      oversizedCall.unsignedHash,
    );
    expectCode(TRANSACTION_ACTIVITY_VALIDATION.InvalidOperation, () =>
      createTransactionActivity({
        ...operation(),
        profile: "single-contract-call-type2-v1",
        rawTransaction: oversizedCall.serialized,
        transactionHash: keccak256(oversizedCall.serialized),
      }),
    );
  });

  test("rejects oversized signed bytes before regex or transaction decoding", () => {
    expectCode(TRANSACTION_ACTIVITY_VALIDATION.InvalidOperation, () =>
      createTransactionActivity({
        ...operation(),
        rawTransaction: `0x02${"aa".repeat(500_000)}`,
      }),
    );
  });

  test("parses bounded receipt evidence and retains only four canonical fields", () => {
    const parsed = parseTransactionReceiptEvidence(
      {
        ...receipt(),
        logs: [{ address: recipient, topics: [], data: "0x" }],
      },
      transactionHash,
    );
    assert.deepEqual(parsed, {
      transactionHash,
      blockHash: receiptBlockHash,
      blockNumber: "0x5",
      status: 1,
    });
    assert.equal(Object.isFrozen(parsed), true);
    assert.equal(parseTransactionReceiptEvidence(null, transactionHash), null);

    expectCode(TRANSACTION_ACTIVITY_VALIDATION.InvalidReceipt, () =>
      parseTransactionReceiptEvidence(
        { ...receipt(), transactionHash: `0x${"55".repeat(32)}` },
        transactionHash,
      ),
    );
    expectCode(TRANSACTION_ACTIVITY_VALIDATION.InvalidReceipt, () =>
      parseTransactionReceiptEvidence(
        { ...receipt(), blockNumber: "0x05" },
        transactionHash,
      ),
    );
    expectCode(TRANSACTION_ACTIVITY_VALIDATION.InvalidReceipt, () =>
      parseTransactionReceiptEvidence(
        { ...receipt(), blockHash: receiptBlockHash.toUpperCase() },
        transactionHash,
      ),
    );
    expectCode(TRANSACTION_ACTIVITY_VALIDATION.InvalidReceipt, () =>
      parseTransactionReceiptEvidence(
        { ...receipt(), extra: "x".repeat(65 * 1024) },
        transactionHash,
      ),
    );
  });

  test("rejects accessors, symbols, nonplain records, cycles, and huge quantities", () => {
    const accessor = { ...receipt() };
    Object.defineProperty(accessor, "status", {
      enumerable: true,
      get: () => "0x1",
    });
    expectCode(TRANSACTION_ACTIVITY_VALIDATION.InvalidReceipt, () =>
      parseTransactionReceiptEvidence(accessor, transactionHash),
    );
    expectCode(TRANSACTION_ACTIVITY_VALIDATION.InvalidReceipt, () =>
      parseTransactionReceiptEvidence(
        { ...receipt(), [Symbol("hidden")]: true },
        transactionHash,
      ),
    );
    expectCode(TRANSACTION_ACTIVITY_VALIDATION.InvalidReceipt, () =>
      parseTransactionReceiptEvidence(
        Object.assign(Object.create({ inherited: true }), receipt()),
        transactionHash,
      ),
    );
    const cyclic = { ...receipt(), nested: {} };
    (cyclic.nested as { cycle?: unknown }).cycle = cyclic;
    expectCode(TRANSACTION_ACTIVITY_VALIDATION.InvalidReceipt, () =>
      parseTransactionReceiptEvidence(cyclic, transactionHash),
    );
    expectCode(TRANSACTION_ACTIVITY_VALIDATION.InvalidReceipt, () =>
      parseTransactionReceiptEvidence(
        { ...receipt(), blockNumber: `0x1${"0".repeat(64)}` },
        transactionHash,
      ),
    );
  });

  test("parses exact block and optional transaction-hash observations", () => {
    assert.deepEqual(
      parseTransactionBlockEvidence(block("0x5", receiptBlockHash)),
      { number: "0x5", hash: receiptBlockHash },
    );
    assert.deepEqual(
      parseTransactionHashObservation(
        {
          hash: transactionHash,
          blockHash: null,
          blockNumber: null,
          transactionIndex: null,
          nonce: "0x7",
        },
        transactionHash,
      ),
      { transactionHash },
    );
    assert.equal(parseTransactionHashObservation(null, transactionHash), null);
    expectCode(TRANSACTION_ACTIVITY_VALIDATION.InvalidBlock, () =>
      parseTransactionBlockEvidence(block("0x01", receiptBlockHash)),
    );
    expectCode(
      TRANSACTION_ACTIVITY_VALIDATION.InvalidTransactionObservation,
      () =>
        parseTransactionHashObservation(
          { hash: `0x${"55".repeat(32)}` },
          transactionHash,
        ),
    );
    expectCode(
      TRANSACTION_ACTIVITY_VALIDATION.InvalidTransactionObservation,
      () =>
        parseTransactionHashObservation(
          {
            hash: transactionHash,
            blockHash: receiptBlockHash,
            blockNumber: "0x5",
            transactionIndex: "0x0",
          },
          transactionHash,
        ),
    );
  });

  for (const [latest, status, confirmations] of [
    ["0x5", "confirmed", 1n],
    ["0x10", "confirmed", 12n],
    ["0x11", "confirmed", 13n],
  ] as const) {
    test(`retains the inclusive confirmation count at latest block ${latest}`, () => {
      const current = createTransactionActivity(operation());
      assert.ok(current);
      const next = reconcileTransactionActivity(
        current,
        observation({ latestBlock: block(latest, latestBlockHash) }),
      );
      assert.equal(next.status, status);
      assert.equal(next.confirmations, confirmations);
      assert.equal(next.receipt?.status, 1);
      assert.equal(Object.isFrozen(next), true);
      assert.equal(Object.isFrozen(next.receipt), true);
    });
  }

  test("exposes receipt success or failure at the first canonical confirmation", () => {
    const current = createTransactionActivity(operation());
    assert.ok(current);
    const failed = reconcileTransactionActivity(
      current,
      observation({
        receipt: receipt("0x0"),
        latestBlock: block("0x5", latestBlockHash),
      }),
    );
    assert.equal(failed.status, "failed");
    assert.equal(failed.confirmations, 1n);
  });

  test("marks receipt disappearance as a process-local reorg then submitted", () => {
    const base = createTransactionActivity(operation());
    assert.ok(base);
    const confirmed = reconcileTransactionActivity(
      base,
      observation({ latestBlock: block("0x10", latestBlockHash) }),
    );
    const reorged = reconcileTransactionActivity(
      confirmed,
      observation({
        receipt: null,
        receiptBlock: null,
        latestBlock: null,
        observedAt: 31,
      }),
    );
    assert.equal(reorged.status, "reorged");
    assert.equal(reorged.receipt, null);
    assert.equal(reorged.reorged, true);

    const submitted = reconcileTransactionActivity(
      reorged,
      observation({
        receipt: null,
        receiptBlock: null,
        latestBlock: null,
        observedAt: 32,
      }),
    );
    assert.equal(submitted.status, "submitted");
    assert.equal(submitted.reorged, true);

    const resumed = reconcileTransactionActivity(
      submitted,
      observation({
        latestBlock: block("0x10", latestBlockHash),
        observedAt: 33,
      }),
    );
    assert.equal(resumed.status, "confirmed");
    assert.equal(resumed.reorged, true);
  });

  test("retains process-local reorg history when canonical receipt placement changes", () => {
    const base = createTransactionActivity(operation());
    assert.ok(base);
    const prior = reconcileTransactionActivity(
      base,
      observation({ latestBlock: block("0x10", latestBlockHash) }),
    );
    assert.equal(prior.confirmations, 12n);
    assert.equal(prior.reorged, false);

    const movedBlockHash = `0x${"77".repeat(32)}`;
    const moved = reconcileTransactionActivity(
      prior,
      observation({
        receipt: {
          ...receipt(),
          blockHash: movedBlockHash,
          blockNumber: "0x6",
        },
        receiptBlock: block("0x6", movedBlockHash),
        latestBlock: block("0x10", latestBlockHash),
        observedAt: 31,
      }),
    );
    assert.equal(moved.status, "confirmed");
    assert.equal(moved.confirmations, 11n);
    assert.equal(moved.reorged, true);
  });

  test("treats a displaced prior receipt as reorged without trusting a fresh mismatch", () => {
    const base = createTransactionActivity(operation());
    assert.ok(base);
    const mismatch = observation({
      receiptBlock: block("0x5", `0x${"66".repeat(32)}`),
    });
    assert.equal(
      reconcileTransactionActivity(base, mismatch).status,
      "submitted",
    );

    const confirmed = reconcileTransactionActivity(base, observation());
    const reorged = reconcileTransactionActivity(confirmed, {
      ...mismatch,
      observedAt: 31,
    });
    assert.equal(reorged.status, "reorged");
    assert.equal(reorged.reorged, true);
  });

  test("uses an exact pending hash only to promote uncertainty to submitted", () => {
    const uncertain = createTransactionActivity(
      operation("submission-uncertain"),
    );
    assert.ok(uncertain);
    const observed = reconcileTransactionActivity(
      uncertain,
      observation({
        receipt: null,
        receiptBlock: null,
        latestBlock: null,
        transaction: {
          hash: transactionHash,
          blockHash: null,
          blockNumber: null,
          transactionIndex: null,
        },
      }),
    );
    assert.equal(observed.status, "submitted");
    assert.equal(observed.confirmations, null);
    assert.equal(observed.receipt, null);

    const signed = createTransactionActivity(operation("signed"));
    assert.ok(signed);
    assert.equal(
      reconcileTransactionActivity(signed, {
        ...observation({
          receipt: null,
          receiptBlock: null,
          latestBlock: null,
          transaction: {
            hash: transactionHash,
            blockHash: null,
            blockNumber: null,
            transactionIndex: null,
          },
        }),
        observedAt: 30,
      }).status,
      "signed",
    );
  });

  test("rejects unsafe receipt/block null triplets and invalid confirmation order", () => {
    const current = createTransactionActivity(operation());
    assert.ok(current);
    expectCode(TRANSACTION_ACTIVITY_VALIDATION.InvalidReconciliation, () =>
      reconcileTransactionActivity(
        current,
        observation({ receipt: null, latestBlock: null }),
      ),
    );
    expectCode(TRANSACTION_ACTIVITY_VALIDATION.InvalidReconciliation, () =>
      reconcileTransactionActivity(
        current,
        observation({ receiptBlock: null }),
      ),
    );
    expectCode(TRANSACTION_ACTIVITY_VALIDATION.InvalidReconciliation, () =>
      reconcileTransactionActivity(
        current,
        observation({ latestBlock: block("0x4", latestBlockHash) }),
      ),
    );
  });

  test("throws on malformed evidence so the application can preserve prior state", () => {
    const current = createTransactionActivity(operation());
    assert.ok(current);
    expectCode(TRANSACTION_ACTIVITY_VALIDATION.InvalidReceipt, () =>
      reconcileTransactionActivity(
        current,
        observation({ receipt: { ...receipt(), status: "0x2" } }),
      ),
    );
    assert.equal(current.status, "submitted");
    assert.equal(current.updatedAt, 20);
  });

  test("does not advance timestamps for a semantically unchanged observation", () => {
    const base = createTransactionActivity(operation());
    assert.ok(base);
    const confirmed = reconcileTransactionActivity(base, observation());
    const same = reconcileTransactionActivity(
      confirmed,
      observation({ observedAt: 40 }),
    );
    assert.equal(same.updatedAt, confirmed.updatedAt);
    assert.deepEqual(same, confirmed);
  });

  test("rejects forged prior snapshots and exact reconciliation accessors", () => {
    const current = createTransactionActivity(operation());
    assert.ok(current);
    expectCode(TRANSACTION_ACTIVITY_VALIDATION.InvalidActivity, () =>
      reconcileTransactionActivity(
        { ...current, rawTransaction } as TransactionActivity & {
          rawTransaction: string;
        },
        observation(),
      ),
    );
    const input = observation();
    Object.defineProperty(input, "receipt", {
      enumerable: true,
      get: () => receipt(),
    });
    expectCode(TRANSACTION_ACTIVITY_VALIDATION.InvalidReconciliation, () =>
      reconcileTransactionActivity(current, input),
    );
  });
});
