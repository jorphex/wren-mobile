import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, test } from "node:test";

import type { SQLiteDatabase } from "expo-sqlite";
import {
  encodeRlp,
  hashAuthorization,
  keccak256,
  Signature,
  toBeHex,
  Transaction,
  Wallet,
  ZeroAddress,
} from "ethers";

import {
  migratePublicDatabase,
  migratePublicDatabaseThroughV35,
} from "./migrations";
import { readEvmChainRegistry } from "./chains";
import { RpcRouter } from "../rpc/router";
import { readEip7702RevocationClearance } from "../../application/eip7702Clearance";
import { createEip1559ReplacementIntent } from "../../domain/eip1559Envelope";
import { MAX_CONTRACT_CALL_DATA_BYTES } from "../../domain/contractCallLimits";
import { parseRpcReferenceBlock } from "../../domain/rpcEvidence";
import {
  decodeNativeSigningProfile,
  publishNativeSigningProfiles,
} from "../../domain/chainSigningProfiles";
import {
  admitTransactionReplacementLineage,
  beginTransactionReplacementAttempt,
  interruptTransactionReplacementAttempt,
} from "./transactionReplacement";
import {
  beginTransactionReview,
  beginTransactionSubmission,
  beginTransactionSubmissionInTransaction,
  consumeTransactionReviewForFeeEdit,
  discardUnsubmittedTransactionInTransaction,
  interruptTransactionReview,
  listTransactionOperations,
  markTransactionSubmissionUncertain,
  markTransactionSubmitted,
  readTransactionOperation,
  readTransactionOperationInTransaction,
  recordSignedTransaction,
  recoverRestoredTransactionOperations,
  type TransactionOperation,
} from "./transactionOperations";

function sqliteAdapter(database: DatabaseSync): SQLiteDatabase {
  const adapter = {
    async execAsync(sql: string) {
      database.exec(sql);
    },
    async runAsync(sql: string, parameters?: unknown) {
      const statement = database.prepare(sql);
      return parameters === undefined
        ? statement.run()
        : statement.run(parameters as Record<string, string | number | null>);
    },
    async getFirstAsync(sql: string, parameters?: unknown) {
      const statement = database.prepare(sql);
      return parameters === undefined
        ? statement.get()
        : statement.get(parameters as Record<string, string | number | null>);
    },
    async getAllAsync(sql: string, parameters?: unknown) {
      const statement = database.prepare(sql);
      return parameters === undefined
        ? statement.all()
        : statement.all(parameters as Record<string, string | number | null>);
    },
    async withExclusiveTransactionAsync(
      operation: (transaction: SQLiteDatabase) => Promise<void>,
    ) {
      database.exec("BEGIN EXCLUSIVE");
      try {
        await operation(adapter as unknown as SQLiteDatabase);
        database.exec("COMMIT");
      } catch (error) {
        database.exec("ROLLBACK");
        throw error;
      }
    },
  };
  return adapter as unknown as SQLiteDatabase;
}

const configFingerprint = `0x${"11".repeat(32)}`;
const preflightFingerprint = `0x${"22".repeat(32)}`;
const signer = new Wallet(
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
);
const signerAddress = signer.address;
const signerId = `local:${"ab".repeat(16)}:${signerAddress.toLowerCase()}`;
const recipient = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";

function unsignedWith(overrides: Record<string, unknown> = {}) {
  return Transaction.from({
    type: 2,
    chainId: 1,
    nonce: 7,
    to: recipient,
    value: 1n,
    gasLimit: 21_000n,
    maxFeePerGas: 2_000_000_000n,
    maxPriorityFeePerGas: 1_000_000_000n,
    data: "0x",
    accessList: [],
    ...overrides,
  }).unsignedSerialized;
}

const unsignedTransaction = unsignedWith();
const signedTransaction = Transaction.from(unsignedTransaction);
signedTransaction.signature = signer.signingKey.sign(
  signedTransaction.unsignedHash,
);
const rawTransaction = signedTransaction.serialized;
const hash = keccak256(rawTransaction);

function signUnsigned(unsigned: string) {
  const transaction = Transaction.from(unsigned);
  transaction.signature = signer.signingKey.sign(transaction.unsignedHash);
  return {
    rawTransaction: transaction.serialized,
    hash: keccak256(transaction.serialized),
  };
}

function revocationPayload() {
  const authorization = {
    address: ZeroAddress,
    chainId: 1n,
    nonce: 8n,
  };
  const template = Transaction.from({
    type: 4,
    chainId: 1n,
    nonce: 7,
    to: signerAddress,
    value: 0n,
    data: "0x",
    gasLimit: 55_000n,
    maxFeePerGas: 2_000_000_000n,
    maxPriorityFeePerGas: 1_000_000_000n,
    accessList: [],
    authorizationList: [
      {
        ...authorization,
        signature: Signature.from({
          yParity: 0,
          r: toBeHex(1n, 32),
          s: toBeHex(1n, 32),
        }),
      },
    ],
  });
  const signed = Transaction.from({
    ...template.toJSON(),
    authorizationList: [
      {
        ...authorization,
        signature: signer.signingKey.sign(hashAuthorization(authorization)),
      },
    ],
  });
  signed.signature = signer.signingKey.sign(signed.unsignedHash);
  return {
    template: template.unsignedSerialized,
    raw: signed.serialized,
    hash: keccak256(signed.serialized),
  };
}

function reviewInput(index: number, createdAt = index + 1) {
  return {
    operationId: `txop:${index.toString(16).padStart(32, "0")}`,
    profile: "native-transfer-type2-v1" as const,
    chainId: "eip155:1",
    configFingerprint,
    preflightFingerprint,
    signerId,
    signerAddress,
    unsignedTransaction,
    createdAt,
    updatedAt: createdAt,
  };
}

function erc20ReviewInput(index: number, createdAt = index + 1) {
  const transfer = Transaction.from({
    type: 2,
    chainId: 1,
    nonce: index,
    to: recipient,
    value: 0n,
    gasLimit: 50_000n,
    maxFeePerGas: 2_000_000_000n,
    maxPriorityFeePerGas: 1_000_000_000n,
    data: `0xa9059cbb${recipient.slice(2).toLowerCase().padStart(64, "0")}${"1".padStart(64, "0")}`,
    accessList: [],
  }).unsignedSerialized;
  return {
    ...reviewInput(index, createdAt),
    profile: "erc20-transfer-type2-v1" as const,
    unsignedTransaction: transfer,
  };
}

async function setup() {
  const database = new DatabaseSync(":memory:");
  const adapter = sqliteAdapter(database);
  await migratePublicDatabase(adapter);
  return { database, adapter };
}

function fillReviewingOperations(
  database: DatabaseSync,
  input: Readonly<{ readonly from: number; readonly through: number }>,
): void {
  database
    .prepare(
      `INSERT INTO transaction_operations (
         operation_id, profile, chain_id, config_fingerprint, preflight_fingerprint,
         signer_id, signer_address, unsigned_transaction, state,
         raw_transaction, hash, created_at, updated_at
       ) WITH RECURSIVE sequence(value) AS (
         VALUES ($from) UNION ALL SELECT value + 1 FROM sequence WHERE value < $through
       ) SELECT 'txop:' || printf('%032x', value), 'native-transfer-type2-v1',
                'eip155:1', $configFingerprint, $preflightFingerprint, $signerId,
                $signerAddress, $unsignedTransaction, 'reviewing', NULL, NULL,
                value + 10, value + 10 FROM sequence`,
    )
    .run({
      $from: input.from,
      $through: input.through,
      $configFingerprint: configFingerprint,
      $preflightFingerprint: preflightFingerprint,
      $signerId: signerId,
      $signerAddress: signerAddress,
      $unsignedTransaction: unsignedTransaction,
    });
}

async function submittedSource(
  adapter: SQLiteDatabase,
  input: Readonly<{
    readonly index: number;
    readonly createdAt: number;
    readonly nonce?: number;
  }>,
) {
  const unsigned =
    input.nonce === undefined
      ? unsignedTransaction
      : unsignedWith({ nonce: input.nonce });
  const payload =
    input.nonce === undefined
      ? { rawTransaction, hash }
      : signUnsigned(unsigned);
  const reviewing = await beginTransactionReview(adapter, {
    ...reviewInput(input.index, input.createdAt),
    unsignedTransaction: unsigned,
  });
  const signed = await recordSignedTransaction(adapter, {
    operationId: reviewing.operationId,
    expectedUpdatedAt: reviewing.updatedAt,
    rawTransaction: payload.rawTransaction,
    hash: payload.hash,
    updatedAt: reviewing.updatedAt + 1,
  });
  const submitting = await beginTransactionSubmission(adapter, {
    operationId: signed.operationId,
    expectedState: "signed",
    expectedUpdatedAt: signed.updatedAt,
    updatedAt: signed.updatedAt + 1,
  });
  return markTransactionSubmitted(adapter, {
    operationId: submitting.operationId,
    expectedUpdatedAt: submitting.updatedAt,
    updatedAt: submitting.updatedAt + 1,
  });
}

describe("SQLite transaction operation outbox", () => {
  test("checks a custom profile for new review and retains its signed bytes through a cold start", async () => {
    const { database, adapter } = await setup();
    const input = {
      ...reviewInput(1),
      chainId: "eip155:90000001",
      unsignedTransaction: unsignedWith({ chainId: 90_000_001 }),
    };
    try {
      await assert.rejects(
        beginTransactionReview(adapter, input),
        /unsupported transaction chain/,
      );
      publishNativeSigningProfiles([
        decodeNativeSigningProfile({
          id: input.chainId,
          name: "Test Network",
          symbol: "TETH",
          testnet: true,
          feeModel: "eip1559",
          referenceBlock: "0x0",
          referenceHash: `0x${"a".repeat(64)}`,
          operations: ["native-transfer"],
          signingProfileHash: `0x${"b".repeat(64)}`,
          revision: 1,
        }),
      ]);
      const operation = await beginTransactionReview(adapter, input);
      const signed = signUnsigned(input.unsignedTransaction);
      await recordSignedTransaction(adapter, {
        operationId: operation.operationId,
        expectedUpdatedAt: operation.updatedAt,
        ...signed,
        updatedAt: operation.updatedAt + 1,
      });
      publishNativeSigningProfiles([]);
      await migratePublicDatabase(adapter);
      const recovered = await readTransactionOperation(
        adapter,
        operation.operationId,
      );
      assert.equal(recovered?.rawTransaction, signed.rawTransaction);
      assert.equal(recovered?.hash, signed.hash);
      assert.equal(recovered?.chainId, input.chainId);
      assert.deepEqual(recovered?.rpcReference, {
        number: "0x0",
        hash: `0x${"a".repeat(64)}`,
      });
    } finally {
      publishNativeSigningProfiles([]);
      database.close();
    }
  });

  test("atomically retires an unchanged fee-edit source and admits its successor", async () => {
    const { adapter } = await setup();
    const source = await beginTransactionReview(adapter, reviewInput(1, 10));
    const successor = reviewInput(2, 12);
    const consumed = await consumeTransactionReviewForFeeEdit(adapter, {
      source,
      sourceUpdatedAt: 11,
      successor,
    });
    assert.equal(consumed.source.state, "interrupted");
    assert.equal(consumed.source.updatedAt, 11);
    assert.equal(consumed.successor.state, "reviewing");
    assert.equal(consumed.successor.operationId, successor.operationId);

    const stale = await beginTransactionReview(adapter, reviewInput(3, 20));
    await assert.rejects(() =>
      consumeTransactionReviewForFeeEdit(adapter, {
        source: { ...stale, updatedAt: stale.updatedAt + 1 },
        sourceUpdatedAt: stale.updatedAt + 2,
        successor: reviewInput(4, 23),
      }),
    );
    assert.equal(
      (await readTransactionOperation(adapter, stale.operationId))?.state,
      "reviewing",
    );

    const rollback = await beginTransactionReview(adapter, reviewInput(5, 30));
    await assert.rejects(() =>
      consumeTransactionReviewForFeeEdit(adapter, {
        source: rollback,
        sourceUpdatedAt: 31,
        successor: { ...reviewInput(6, 32), updatedAt: 0 },
      }),
    );
    assert.equal(
      (await readTransactionOperation(adapter, rollback.operationId))?.state,
      "reviewing",
    );

    const contractSource = await beginTransactionReview(adapter, {
      ...reviewInput(7, 40),
      profile: "single-contract-call-type2-v1",
    });
    const contractSuccessor = await consumeTransactionReviewForFeeEdit(
      adapter,
      {
        source: contractSource,
        sourceUpdatedAt: 41,
        successor: {
          ...reviewInput(8, 42),
          profile: "single-contract-call-type2-v1",
        },
      },
    );
    assert.equal(
      contractSuccessor.successor.profile,
      "single-contract-call-type2-v1",
    );

    const erc20Source = await beginTransactionReview(
      adapter,
      erc20ReviewInput(9, 50),
    );
    const erc20Successor = await consumeTransactionReviewForFeeEdit(adapter, {
      source: erc20Source,
      sourceUpdatedAt: 51,
      successor: erc20ReviewInput(10, 52),
    });
    assert.equal(erc20Successor.successor.profile, "erc20-transfer-type2-v1");
  });

  test("reads a validated operation inside a caller-owned transaction", async () => {
    const { database, adapter } = await setup();
    const expected = await beginTransactionReview(adapter, reviewInput(31));
    let actual: TransactionOperation | null | undefined;
    await adapter.withExclusiveTransactionAsync(async (transaction) => {
      actual = await readTransactionOperationInTransaction(
        transaction,
        expected.operationId,
      );
    });
    assert.deepEqual(actual, expected);

    database.exec("PRAGMA ignore_check_constraints = ON");
    database
      .prepare(
        "UPDATE transaction_operations SET hash = ? WHERE operation_id = ?",
      )
      .run(`0x${"00".repeat(32)}`, expected.operationId);
    database.exec("PRAGMA ignore_check_constraints = OFF");
    await assert.rejects(() =>
      adapter.withExclusiveTransactionAsync(async (transaction) => {
        await readTransactionOperationInTransaction(
          transaction,
          expected.operationId,
        );
      }),
    );
    database.close();
  });

  test("persists the one-way signed transaction lifecycle and immutable bytes", async () => {
    const { database, adapter } = await setup();
    const initial = await beginTransactionReview(adapter, reviewInput(1));
    const duplicate = await beginTransactionReview(adapter, reviewInput(1));
    assert.deepEqual(duplicate, initial);
    assert.ok(Object.isFrozen(initial));

    const signed = await recordSignedTransaction(adapter, {
      operationId: initial.operationId,
      expectedUpdatedAt: initial.updatedAt,
      rawTransaction,
      hash,
      updatedAt: 3,
    });
    assert.equal(signed.state, "signed");
    assert.equal(signed.rawTransaction, rawTransaction);

    const submitting = await beginTransactionSubmission(adapter, {
      operationId: signed.operationId,
      expectedState: "signed",
      expectedUpdatedAt: signed.updatedAt,
      updatedAt: 4,
    });
    const uncertain = await markTransactionSubmissionUncertain(adapter, {
      operationId: submitting.operationId,
      expectedUpdatedAt: submitting.updatedAt,
      updatedAt: 5,
    });
    const retrying = await beginTransactionSubmission(adapter, {
      operationId: uncertain.operationId,
      expectedState: "submission-uncertain",
      expectedUpdatedAt: uncertain.updatedAt,
      updatedAt: 6,
    });
    const submitted = await markTransactionSubmitted(adapter, {
      operationId: retrying.operationId,
      expectedUpdatedAt: retrying.updatedAt,
      updatedAt: 7,
    });
    assert.equal(submitted.state, "submitted");
    assert.equal(submitted.unsignedTransaction, unsignedTransaction);
    assert.equal(submitted.rawTransaction, rawTransaction);
    assert.equal(submitted.hash, hash);
    assert.equal(
      (await readTransactionOperation(adapter, initial.operationId))?.state,
      "submitted",
    );
    const listed = await listTransactionOperations(adapter);
    assert.ok(Object.isFrozen(listed));
    assert.deepEqual(listed, [submitted]);
    database.close();
  });

  test("persists a profile-discriminated zero-value native transfer", async () => {
    const { database, adapter } = await setup();
    const zeroValue = unsignedWith({ value: 0n });
    const operation = await beginTransactionReview(adapter, {
      ...reviewInput(2, 10),
      unsignedTransaction: zeroValue,
    });

    assert.equal(Transaction.from(operation.unsignedTransaction).value, 0n);
    database.close();
  });

  test("persists a profile-discriminated contract call with zero value and calldata", async () => {
    const { database, adapter } = await setup();
    const contractUnsigned = unsignedWith({ value: 0n, data: "0x1234" });
    const signedPayload = signUnsigned(contractUnsigned);
    const initial = await beginTransactionReview(adapter, {
      ...reviewInput(29, 100),
      profile: "single-contract-call-type2-v1",
      unsignedTransaction: contractUnsigned,
    });
    assert.equal(initial.profile, "single-contract-call-type2-v1");
    const signed = await recordSignedTransaction(adapter, {
      operationId: initial.operationId,
      expectedUpdatedAt: initial.updatedAt,
      rawTransaction: signedPayload.rawTransaction,
      hash: signedPayload.hash,
      updatedAt: 101,
    });
    assert.equal(signed.profile, "single-contract-call-type2-v1");
    assert.equal(Transaction.from(signed.rawTransaction!).data, "0x1234");
    assert.equal(Transaction.from(signed.rawTransaction!).value, 0n);
    database.close();
  });

  test("admits exact Base fee-aware profiles while Katana remains fixed-Earn-only", async () => {
    const { database, adapter } = await setup();
    const contractUnsigned = unsignedWith({
      chainId: 8453,
      value: 0n,
      data: "0x1234",
    });
    const baseEarn = await beginTransactionReview(adapter, {
      ...reviewInput(290, 100),
      profile: "earn-workflow-contract-call-type2-v1",
      chainId: "eip155:8453",
      unsignedTransaction: contractUnsigned,
    });
    assert.equal(baseEarn.chainId, "eip155:8453");

    const katanaEarn = await beginTransactionReview(adapter, {
      ...reviewInput(291, 101),
      profile: "earn-workflow-contract-call-type2-v1",
      chainId: "eip155:747474",
      unsignedTransaction: unsignedWith({
        chainId: 747474,
        value: 0n,
        data: "0x1234",
      }),
    });
    assert.equal(katanaEarn.chainId, "eip155:747474");

    const baseNative = await beginTransactionReview(adapter, {
      ...reviewInput(292, 102),
      chainId: "eip155:8453",
      unsignedTransaction: unsignedWith({ chainId: 8453 }),
    });
    assert.equal(baseNative.chainId, "eip155:8453");
    const baseErc20 = await beginTransactionReview(adapter, {
      ...erc20ReviewInput(293, 103),
      chainId: "eip155:8453",
      unsignedTransaction: unsignedWith({
        chainId: 8453,
        value: 0n,
        data: `0xa9059cbb${"0".repeat(24)}${recipient.slice(2).toLowerCase()}${"0".repeat(63)}1`,
      }),
    });
    assert.equal(baseErc20.chainId, "eip155:8453");
    const baseCall = await beginTransactionReview(adapter, {
      ...reviewInput(294, 104),
      profile: "single-contract-call-type2-v1",
      chainId: "eip155:8453",
      unsignedTransaction: contractUnsigned,
    });
    assert.equal(baseCall.chainId, "eip155:8453");
    await assert.rejects(() =>
      beginTransactionReview(adapter, {
        ...reviewInput(295, 105),
        profile: "native-transfer-type2-v1",
        chainId: "eip155:747474",
        unsignedTransaction: unsignedWith({ chainId: 747474 }),
      }),
    );
    database.close();
  });

  test("persists only canonical ERC-20 transfer calldata for its distinct profile", async () => {
    const { database, adapter } = await setup();
    const token = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
    const transfer = `0xa9059cbb${"0".repeat(24)}${recipient.slice(2).toLowerCase()}${"0".repeat(63)}1`;
    const operation = await beginTransactionReview(adapter, {
      ...reviewInput(36),
      profile: "erc20-transfer-type2-v1",
      unsignedTransaction: unsignedWith({
        to: token,
        value: 0n,
        data: transfer,
      }),
    });
    assert.equal(operation.profile, "erc20-transfer-type2-v1");
    await assert.rejects(() =>
      beginTransactionReview(adapter, {
        ...reviewInput(37),
        profile: "erc20-transfer-type2-v1",
        unsignedTransaction: unsignedWith({
          to: token,
          value: 0n,
          data: "0x095ea7b3",
        }),
      }),
    );
    await assert.rejects(() =>
      beginTransactionReview(adapter, {
        ...reviewInput(38),
        profile: "erc20-transfer-type2-v1",
        unsignedTransaction: unsignedWith({
          to: token,
          value: 1n,
          data: transfer,
        }),
      }),
    );
    database.close();
  });

  test("persists an exact type-4 self-revocation without treating its template as broadcastable", async () => {
    const { database, adapter } = await setup();
    const payload = revocationPayload();
    const reviewing = await beginTransactionReview(adapter, {
      ...reviewInput(39, 300),
      profile: "eip7702-self-revocation-type4-v1",
      unsignedTransaction: payload.template,
    });
    assert.equal(
      Transaction.from(reviewing.unsignedTransaction).signature,
      null,
    );
    const signed = await recordSignedTransaction(adapter, {
      operationId: reviewing.operationId,
      expectedUpdatedAt: reviewing.updatedAt,
      rawTransaction: payload.raw,
      hash: payload.hash,
      updatedAt: 301,
    });
    assert.equal(signed.profile, "eip7702-self-revocation-type4-v1");
    assert.equal(Transaction.from(signed.rawTransaction!).type, 4);

    const wrongAuthorization = Transaction.from(payload.raw);
    wrongAuthorization.authorizationList = [
      {
        address: ZeroAddress,
        chainId: 1n,
        nonce: 9n,
        signature: signer.signingKey.sign(
          hashAuthorization({ address: ZeroAddress, chainId: 1n, nonce: 9n }),
        ),
      },
    ];
    wrongAuthorization.signature = signer.signingKey.sign(
      wrongAuthorization.unsignedHash,
    );
    await assert.rejects(() =>
      beginTransactionReview(adapter, {
        ...reviewInput(40, 400),
        profile: "eip7702-self-revocation-type4-v1",
        unsignedTransaction: wrongAuthorization.unsignedSerialized,
      }),
    );
    database.close();
  });

  test("reads delegation clearance only after checking the outbox network reference", async () => {
    const { database, adapter } = await setup();
    try {
      const chain = (await readEvmChainRegistry(adapter)).selected;
      const rpcReference = parseRpcReferenceBlock(
        "0x10",
        "0x" + "c".repeat(64),
      );
      const blockHash = "0x" + "d".repeat(64);
      const payload = revocationPayload();
      const calls: [string, unknown][] = [];
      const rpc = new RpcRouter({
        chainId: chain.id,
        endpoints: chain.rpcEndpoints,
        transport: {
          async fetch(_url, init) {
            const { id, method, params } = JSON.parse(String(init.body));
            calls.push([method, params]);
            const replies: Record<string, unknown> = {
              eth_chainId: "0x1",
              eth_getBlockByNumber:
                params?.[0] === rpcReference.number
                  ? rpcReference
                  : { number: "0x20", hash: blockHash },
              eth_getTransactionReceipt: {
                blockNumber: "0x20",
                blockHash,
                transactionHash: payload.hash,
                status: "0x1",
              },
              eth_getCode: "0x",
            };
            return new Response(
              JSON.stringify({ jsonrpc: "2.0", id, result: replies[method] }),
            );
          },
        },
      });
      const reviewing = await beginTransactionReview(adapter, {
        ...reviewInput(39, 300),
        profile: "eip7702-self-revocation-type4-v1",
        unsignedTransaction: payload.template,
        configFingerprint: rpc.getConfigFingerprint(),
      });
      const signed = await recordSignedTransaction(adapter, {
        operationId: reviewing.operationId,
        expectedUpdatedAt: reviewing.updatedAt,
        rawTransaction: payload.raw,
        hash: payload.hash,
        updatedAt: 301,
      });
      const submitting = await beginTransactionSubmission(adapter, {
        operationId: signed.operationId,
        expectedUpdatedAt: signed.updatedAt,
        expectedState: "signed",
        updatedAt: 302,
      });
      const submitted = await markTransactionSubmitted(adapter, {
        operationId: submitting.operationId,
        expectedUpdatedAt: submitting.updatedAt,
        updatedAt: 303,
      });
      // Represent a review made against an older reference block.
      database
        .prepare(
          "UPDATE transaction_operations SET rpc_reference = ? WHERE operation_id = ?",
        )
        .run(
          rpcReference.number + ":" + rpcReference.hash,
          submitted.operationId,
        );
      const evidence = await readEip7702RevocationClearance(
        adapter,
        submitted.operationId,
        rpc,
      );
      assert.equal(evidence.clearance, "cleared");
      assert.deepEqual(calls.slice(0, 3), [
        ["eth_chainId", []],
        ["eth_getBlockByNumber", [rpcReference.number, false]],
        ["eth_getTransactionReceipt", [payload.hash]],
      ]);
    } finally {
      database.close();
    }
  });

  test("enforces each transaction profile without accepting profile relabeling", async () => {
    const { database, adapter } = await setup();
    const contractUnsigned = unsignedWith({ value: 0n, data: "0x1234" });
    await assert.rejects(() =>
      beginTransactionReview(adapter, {
        ...reviewInput(32),
        unsignedTransaction: contractUnsigned,
      }),
    );
    await assert.rejects(() =>
      beginTransactionReview(adapter, {
        ...reviewInput(33),
        profile: "native-transfer-type2-v1",
        unsignedTransaction: unsignedWith({ value: 1n, data: "0x12" }),
      }),
    );
    await assert.rejects(() =>
      beginTransactionReview(adapter, {
        ...reviewInput(34),
        profile: "single-contract-call-type2-v1",
        unsignedTransaction: unsignedWith({
          value: 0n,
          data: `0x${"aa".repeat(MAX_CONTRACT_CALL_DATA_BYTES + 1)}`,
        }),
      }),
    );

    const native = await beginTransactionReview(adapter, reviewInput(35));
    await assert.rejects(() =>
      beginTransactionReview(adapter, {
        ...reviewInput(35),
        profile: "single-contract-call-type2-v1",
      }),
    );
    database.exec("PRAGMA ignore_check_constraints = ON");
    database
      .prepare(
        "UPDATE transaction_operations SET profile = 'forged-profile' WHERE operation_id = ?",
      )
      .run(native.operationId);
    database.exec("PRAGMA ignore_check_constraints = OFF");
    await assert.rejects(() => listTransactionOperations(adapter));
    database.close();
  });

  test("upgrades a populated v35 outbox and recovers larger exact signed bytes", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    try {
      await migratePublicDatabaseThroughV35(adapter);
      const old = await beginTransactionReview(adapter, reviewInput(42));
      database
        .prepare("INSERT INTO activity_archives VALUES (?, 50)")
        .run(old.operationId);
      const operation = {
        ...reviewInput(51),
        profile: "single-contract-call-type2-v1" as const,
        unsignedTransaction: unsignedWith({ data: `0x${"ab".repeat(2_048)}` }),
      };
      await assert.rejects(
        beginTransactionReview(adapter, operation),
        /CHECK constraint failed/,
      );
      await migratePublicDatabase(adapter);
      assert.deepEqual(
        await readTransactionOperation(adapter, old.operationId),
        old,
      );
      assert.equal(
        database.prepare("SELECT operation_id FROM activity_archives").get()
          ?.operation_id,
        old.operationId,
      );
      assert.deepEqual(database.prepare("PRAGMA foreign_key_check").all(), []);
      assert.equal(
        database.prepare("PRAGMA foreign_keys").get()?.foreign_keys,
        1,
      );

      const review = await beginTransactionReview(adapter, operation);
      const signed = signUnsigned(operation.unsignedTransaction);
      await recordSignedTransaction(adapter, {
        operationId: review.operationId,
        expectedUpdatedAt: review.updatedAt,
        rawTransaction: signed.rawTransaction,
        hash: signed.hash,
        updatedAt: review.updatedAt + 1,
      });
      await migratePublicDatabase(adapter);
      assert.equal(
        (await readTransactionOperation(adapter, review.operationId))
          ?.rawTransaction,
        signed.rawTransaction,
      );
    } finally {
      database.close();
    }
  });

  test("a committed submission CAS rejects a competing discard", async () => {
    const { database, adapter } = await setup();
    const initial = await beginTransactionReview(adapter, reviewInput(30, 200));
    const signed = await recordSignedTransaction(adapter, {
      operationId: initial.operationId,
      expectedUpdatedAt: initial.updatedAt,
      rawTransaction,
      hash,
      updatedAt: 201,
    });
    let submitting: TransactionOperation | undefined;
    await adapter.withExclusiveTransactionAsync(async (transaction) => {
      submitting = await beginTransactionSubmissionInTransaction(transaction, {
        operationId: signed.operationId,
        expectedState: "signed",
        expectedUpdatedAt: signed.updatedAt,
        updatedAt: 202,
      });
    });
    assert.equal(submitting?.state, "submitting");
    await assert.rejects(
      adapter.withExclusiveTransactionAsync(async (transaction) => {
        await discardUnsubmittedTransactionInTransaction(transaction, {
          operationId: signed.operationId,
          expectedUpdatedAt: signed.updatedAt,
          updatedAt: 203,
        });
      }),
      /changed since it was loaded/u,
    );
    assert.deepEqual(
      await readTransactionOperation(adapter, signed.operationId),
      submitting,
    );
    database.close();
  });

  test("recovers reviews and submissions at one timestamp without changing other states", async () => {
    const { database, adapter } = await setup();
    const reviewing = await beginTransactionReview(adapter, reviewInput(2, 10));
    const submissionReview = await beginTransactionReview(
      adapter,
      reviewInput(3, 12),
    );
    const signed = await recordSignedTransaction(adapter, {
      operationId: submissionReview.operationId,
      expectedUpdatedAt: submissionReview.updatedAt,
      rawTransaction,
      hash,
      updatedAt: 13,
    });
    const submitting = await beginTransactionSubmission(adapter, {
      operationId: signed.operationId,
      expectedState: "signed",
      expectedUpdatedAt: signed.updatedAt,
      updatedAt: 14,
    });
    const unchangedReview = await beginTransactionReview(
      adapter,
      reviewInput(4, 16),
    );
    const unchanged = await interruptTransactionReview(adapter, {
      operationId: unchangedReview.operationId,
      expectedUpdatedAt: unchangedReview.updatedAt,
      updatedAt: 17,
    });
    const uncertainReview = await beginTransactionReview(
      adapter,
      reviewInput(5, 18),
    );
    const uncertainSigned = await recordSignedTransaction(adapter, {
      operationId: uncertainReview.operationId,
      expectedUpdatedAt: uncertainReview.updatedAt,
      rawTransaction,
      hash,
      updatedAt: 19,
    });
    const uncertainSubmitting = await beginTransactionSubmission(adapter, {
      operationId: uncertainSigned.operationId,
      expectedState: "signed",
      expectedUpdatedAt: uncertainSigned.updatedAt,
      updatedAt: 20,
    });
    const uncertain = await markTransactionSubmissionUncertain(adapter, {
      operationId: uncertainSubmitting.operationId,
      expectedUpdatedAt: uncertainSubmitting.updatedAt,
      updatedAt: 21,
    });
    const submittedReview = await beginTransactionReview(
      adapter,
      reviewInput(6, 22),
    );
    const submittedSigned = await recordSignedTransaction(adapter, {
      operationId: submittedReview.operationId,
      expectedUpdatedAt: submittedReview.updatedAt,
      rawTransaction,
      hash,
      updatedAt: 23,
    });
    const submittedSubmitting = await beginTransactionSubmission(adapter, {
      operationId: submittedSigned.operationId,
      expectedState: "signed",
      expectedUpdatedAt: submittedSigned.updatedAt,
      updatedAt: 24,
    });
    const submitted = await markTransactionSubmitted(adapter, {
      operationId: submittedSubmitting.operationId,
      expectedUpdatedAt: submittedSubmitting.updatedAt,
      updatedAt: 25,
    });

    let clockCalls = 0;
    const restored = await recoverRestoredTransactionOperations(adapter, () => {
      clockCalls += 1;
      return 13;
    });
    assert.equal(clockCalls, 1);
    assert.deepEqual(restored, [
      { ...reviewing, state: "interrupted", updatedAt: 15 },
      { ...submitting, state: "submission-uncertain", updatedAt: 15 },
      unchanged,
      uncertain,
      submitted,
    ]);
    await assert.rejects(() =>
      recordSignedTransaction(adapter, {
        operationId: reviewing.operationId,
        expectedUpdatedAt: 15,
        rawTransaction,
        hash,
        updatedAt: 18,
      }),
    );
    database.close();
  });

  test("does not sample time or mutate when no crash state exists", async () => {
    const { database, adapter } = await setup();
    const review = await beginTransactionReview(adapter, reviewInput(5, 20));
    const interrupted = await interruptTransactionReview(adapter, {
      operationId: review.operationId,
      expectedUpdatedAt: review.updatedAt,
      updatedAt: 21,
    });
    const restored = await recoverRestoredTransactionOperations(adapter, () => {
      throw new Error("clock must not be read");
    });
    assert.deepEqual(restored, [interrupted]);
    assert.deepEqual(await listTransactionOperations(adapter), [interrupted]);
    database.close();
  });

  test("fails crash recovery atomically on time overflow or corrupt rows", async () => {
    const { database, adapter } = await setup();
    const reviewing = await beginTransactionReview(adapter, reviewInput(6, 30));
    const submissionReview = await beginTransactionReview(
      adapter,
      reviewInput(7, 31),
    );
    const signed = await recordSignedTransaction(adapter, {
      operationId: submissionReview.operationId,
      expectedUpdatedAt: submissionReview.updatedAt,
      rawTransaction,
      hash,
      updatedAt: 32,
    });
    const submitting = await beginTransactionSubmission(adapter, {
      operationId: signed.operationId,
      expectedState: "signed",
      expectedUpdatedAt: signed.updatedAt,
      updatedAt: 33,
    });
    database
      .prepare(
        "UPDATE transaction_operations SET updated_at = ? WHERE operation_id = ?",
      )
      .run(Number.MAX_SAFE_INTEGER, submitting.operationId);

    let clockCalls = 0;
    await assert.rejects(
      () =>
        recoverRestoredTransactionOperations(adapter, () => {
          clockCalls += 1;
          return 40;
        }),
      /cannot advance safely/,
    );
    assert.equal(clockCalls, 0);
    assert.deepEqual(
      (await listTransactionOperations(adapter)).map((operation) => ({
        state: operation.state,
        updatedAt: operation.updatedAt,
      })),
      [
        { state: "reviewing", updatedAt: reviewing.updatedAt },
        { state: "submitting", updatedAt: Number.MAX_SAFE_INTEGER },
      ],
    );

    database.exec("PRAGMA ignore_check_constraints = ON");
    database
      .prepare(
        "UPDATE transaction_operations SET raw_transaction = NULL WHERE operation_id = ?",
      )
      .run(submitting.operationId);
    database.exec("PRAGMA ignore_check_constraints = OFF");
    await assert.rejects(() =>
      recoverRestoredTransactionOperations(adapter, () => 40),
    );
    assert.equal(
      database
        .prepare(
          "SELECT state FROM transaction_operations WHERE operation_id = ?",
        )
        .get(reviewing.operationId)?.state,
      "reviewing",
    );
    database.close();
  });

  test("rolls back every recovery transition when the atomic update fails", async () => {
    const { database, adapter } = await setup();
    await beginTransactionReview(adapter, reviewInput(8, 40));
    const submissionReview = await beginTransactionReview(
      adapter,
      reviewInput(9, 41),
    );
    const signed = await recordSignedTransaction(adapter, {
      operationId: submissionReview.operationId,
      expectedUpdatedAt: submissionReview.updatedAt,
      rawTransaction,
      hash,
      updatedAt: 42,
    });
    await beginTransactionSubmission(adapter, {
      operationId: signed.operationId,
      expectedState: "signed",
      expectedUpdatedAt: signed.updatedAt,
      updatedAt: 43,
    });
    database.exec(`CREATE TRIGGER reject_submission_recovery
      BEFORE UPDATE ON transaction_operations
      WHEN OLD.state = 'submitting'
      BEGIN
        SELECT RAISE(ABORT, 'injected recovery failure');
      END`);

    await assert.rejects(
      () => recoverRestoredTransactionOperations(adapter, () => 50),
      /injected recovery failure/,
    );
    assert.deepEqual(
      (await listTransactionOperations(adapter)).map((entry) => entry.state),
      ["reviewing", "submitting"],
    );
    database.close();
  });

  test("optimistically interrupts one live rejected review", async () => {
    const { database, adapter } = await setup();
    const first = await beginTransactionReview(adapter, reviewInput(20, 100));
    const second = await beginTransactionReview(adapter, reviewInput(21, 101));
    await assert.rejects(() =>
      interruptTransactionReview(adapter, {
        operationId: first.operationId,
        expectedUpdatedAt: 99,
        updatedAt: 102,
      }),
    );
    const interrupted = await interruptTransactionReview(adapter, {
      operationId: first.operationId,
      expectedUpdatedAt: 100,
      updatedAt: 102,
    });
    assert.equal(interrupted.state, "interrupted");
    assert.equal(
      (await readTransactionOperation(adapter, second.operationId))?.state,
      "reviewing",
    );
    await assert.rejects(() =>
      interruptTransactionReview(adapter, {
        operationId: first.operationId,
        expectedUpdatedAt: 102,
        updatedAt: 103,
      }),
    );
    database.close();
  });

  test("rejects stale writers and invalid prior states", async () => {
    const { database, adapter } = await setup();
    const initial = await beginTransactionReview(adapter, reviewInput(4, 20));
    const signed = await recordSignedTransaction(adapter, {
      operationId: initial.operationId,
      expectedUpdatedAt: 20,
      rawTransaction,
      hash,
      updatedAt: 21,
    });
    await assert.rejects(() =>
      recordSignedTransaction(adapter, {
        operationId: initial.operationId,
        expectedUpdatedAt: 20,
        rawTransaction,
        hash,
        updatedAt: 22,
      }),
    );
    await assert.rejects(() =>
      beginTransactionSubmission(adapter, {
        operationId: signed.operationId,
        expectedState: "signed",
        expectedUpdatedAt: 20,
        updatedAt: 22,
      }),
    );
    const submitting = await beginTransactionSubmission(adapter, {
      operationId: signed.operationId,
      expectedState: "signed",
      expectedUpdatedAt: 21,
      updatedAt: 22,
    });
    await assert.rejects(() =>
      beginTransactionSubmission(adapter, {
        operationId: submitting.operationId,
        expectedState: "signed",
        expectedUpdatedAt: 22,
        updatedAt: 23,
      }),
    );
    const uncertain = await markTransactionSubmissionUncertain(adapter, {
      operationId: submitting.operationId,
      expectedUpdatedAt: 22,
      updatedAt: 23,
    });
    await assert.rejects(() =>
      markTransactionSubmitted(adapter, {
        operationId: uncertain.operationId,
        expectedUpdatedAt: 23,
        updatedAt: 24,
      }),
    );
    database.close();
  });

  test("rejects noncanonical metadata, oversized bytes, and hash mismatches", async () => {
    const { database, adapter } = await setup();
    await assert.rejects(() =>
      beginTransactionReview(adapter, {
        ...reviewInput(5, 30),
        chainId: "eip155:01",
      }),
    );
    await assert.rejects(() =>
      beginTransactionReview(adapter, {
        ...reviewInput(5, 30),
        signerAddress: signerAddress.toLowerCase(),
      }),
    );
    await assert.rejects(() =>
      beginTransactionReview(adapter, {
        ...reviewInput(5, 30),
        chainId: "eip155:5",
      }),
    );
    await assert.rejects(() =>
      beginTransactionReview(adapter, {
        ...reviewInput(5, 30),
        unsignedTransaction: rawTransaction,
      }),
    );
    const initial = await beginTransactionReview(adapter, reviewInput(5, 30));
    await assert.rejects(() =>
      recordSignedTransaction(adapter, {
        operationId: initial.operationId,
        expectedUpdatedAt: 30,
        rawTransaction,
        hash: `0x${"00".repeat(32)}`,
        updatedAt: 31,
      }),
    );
    const differentUnsigned = Transaction.from(unsignedTransaction);
    differentUnsigned.nonce = 8;
    differentUnsigned.signature = signer.signingKey.sign(
      differentUnsigned.unsignedHash,
    );
    await assert.rejects(() =>
      recordSignedTransaction(adapter, {
        operationId: initial.operationId,
        expectedUpdatedAt: 30,
        rawTransaction: differentUnsigned.serialized,
        hash: keccak256(differentUnsigned.serialized),
        updatedAt: 31,
      }),
    );
    const otherSigner = Wallet.createRandom();
    const wrongSignerTransaction = Transaction.from(unsignedTransaction);
    wrongSignerTransaction.signature = otherSigner.signingKey.sign(
      wrongSignerTransaction.unsignedHash,
    );
    await assert.rejects(() =>
      recordSignedTransaction(adapter, {
        operationId: initial.operationId,
        expectedUpdatedAt: 30,
        rawTransaction: wrongSignerTransaction.serialized,
        hash: keccak256(wrongSignerTransaction.serialized),
        updatedAt: 31,
      }),
    );
    await assert.rejects(() =>
      recordSignedTransaction(adapter, {
        operationId: initial.operationId,
        expectedUpdatedAt: 30,
        rawTransaction: `0x02${"00".repeat(1024)}`,
        hash: keccak256(`0x02${"00".repeat(1024)}`),
        updatedAt: 31,
      }),
    );
    database.close();
  });

  test("rejects unsigned authority outside the reachable native-transfer profile", async () => {
    const { database, adapter } = await setup();
    const invalidProfiles: readonly [string, Record<string, unknown>][] = [
      ["contract creation", { to: null }],
      ["calldata", { data: "0x01" }],
      [
        "access list",
        { accessList: [{ address: recipient, storageKeys: [] }] },
      ],
      ["zero recipient", { to: "0x0000000000000000000000000000000000000000" }],
      ["zero gas", { gasLimit: 0n }],
      ["gas limit cap", { gasLimit: 12_500_001n }],
      ["max fee cap", { maxFeePerGas: 9_999_000_000_001n }],
    ];
    for (const [label, overrides] of invalidProfiles) {
      const candidate = unsignedWith(overrides);
      await assert.rejects(
        () =>
          beginTransactionReview(adapter, {
            ...reviewInput(7, 50),
            unsignedTransaction: candidate,
          }),
        label,
      );
    }
    const unsafeNonce = `0x02${encodeRlp([
      "0x01",
      toBeHex(BigInt(Number.MAX_SAFE_INTEGER) + 1n),
      toBeHex(1_000_000_000n),
      toBeHex(2_000_000_000n),
      toBeHex(21_000),
      recipient,
      "0x01",
      "0x",
      [],
    ]).slice(2)}`;
    await assert.rejects(() =>
      beginTransactionReview(adapter, {
        ...reviewInput(8, 51),
        unsignedTransaction: unsafeNonce,
      }),
    );
    const invertedFees = `0x02${encodeRlp([
      "0x01",
      "0x07",
      "0x03",
      "0x02",
      toBeHex(21_000),
      recipient,
      "0x01",
      "0x",
      [],
    ]).slice(2)}`;
    await assert.rejects(() =>
      beginTransactionReview(adapter, {
        ...reviewInput(9, 52),
        unsignedTransaction: invertedFees,
      }),
    );
    assert.equal((await listTransactionOperations(adapter)).length, 0);
    database.close();
  });

  test("fails closed on malformed rows", async () => {
    const { database, adapter } = await setup();
    const initial = await beginTransactionReview(adapter, reviewInput(6, 40));
    await recordSignedTransaction(adapter, {
      operationId: initial.operationId,
      expectedUpdatedAt: 40,
      rawTransaction,
      hash,
      updatedAt: 41,
    });
    const differentAuthority = Transaction.from(unsignedTransaction);
    differentAuthority.nonce = 9;
    database
      .prepare(
        "UPDATE transaction_operations SET unsigned_transaction = ? WHERE operation_id = ?",
      )
      .run(differentAuthority.unsignedSerialized, initial.operationId);
    await assert.rejects(() => listTransactionOperations(adapter));
    database
      .prepare(
        "UPDATE transaction_operations SET unsigned_transaction = ? WHERE operation_id = ?",
      )
      .run(unsignedTransaction, initial.operationId);
    database.exec("PRAGMA ignore_check_constraints = ON");
    database
      .prepare(
        "UPDATE transaction_operations SET hash = ? WHERE operation_id = ?",
      )
      .run(`0x${"00".repeat(32)}`, initial.operationId);
    database.exec("PRAGMA ignore_check_constraints = OFF");
    await assert.rejects(() => listTransactionOperations(adapter));
    await assert.rejects(() =>
      readTransactionOperation(adapter, initial.operationId),
    );
    database.close();
  });

  test("enforces the 1000-row capacity while preserving exact idempotence", async () => {
    const { database, adapter } = await setup();
    database
      .prepare(
        `INSERT INTO transaction_operations (
           operation_id, profile, chain_id, config_fingerprint, preflight_fingerprint,
           signer_id, signer_address, unsigned_transaction, state,
           raw_transaction, hash, created_at, updated_at
         )
         WITH RECURSIVE sequence(value) AS (
           VALUES (0) UNION ALL SELECT value + 1 FROM sequence WHERE value < 999
         )
         SELECT 'txop:' || printf('%032x', value), 'native-transfer-type2-v1',
                'eip155:1', ?, ?, ?, ?, ?,
                'reviewing', NULL, NULL, value + 1, value + 1
         FROM sequence`,
      )
      .run(
        configFingerprint,
        preflightFingerprint,
        signerId,
        signerAddress,
        unsignedTransaction,
      );

    assert.equal((await listTransactionOperations(adapter)).length, 1000);
    assert.equal(
      (await beginTransactionReview(adapter, reviewInput(0, 1))).operationId,
      reviewInput(0).operationId,
    );
    for (const [index, state] of [
      [0, "signed"],
      [1, "submitting"],
      [2, "submission-uncertain"],
    ] as const) {
      database
        .prepare(
          `UPDATE transaction_operations
           SET state = ?, raw_transaction = ?, hash = ?
           WHERE operation_id = ?`,
        )
        .run(
          state,
          rawTransaction,
          hash,
          `txop:${index.toString(16).padStart(32, "0")}`,
        );
    }
    await assert.rejects(() =>
      beginTransactionReview(adapter, {
        ...reviewInput(0xffff, 1001),
        operationId: `txop:${"ff".repeat(16)}`,
      }),
    );
    assert.deepEqual(
      (await listTransactionOperations(adapter))
        .slice(0, 3)
        .map((operation) => operation.state),
      ["signed", "submitting", "submission-uncertain"],
    );
    database.close();
  });

  test("deterministically prunes only older safe terminal rows", async () => {
    const { database, adapter } = await setup();
    const old = await beginTransactionReview(adapter, reviewInput(30, 1));
    await interruptTransactionReview(adapter, {
      operationId: old.operationId,
      expectedUpdatedAt: 1,
      updatedAt: 2,
    });
    database
      .prepare(
        `INSERT INTO transaction_operations (
           operation_id, profile, chain_id, config_fingerprint, preflight_fingerprint,
           signer_id, signer_address, unsigned_transaction, state,
           raw_transaction, hash, created_at, updated_at
         )
         WITH RECURSIVE sequence(value) AS (
           VALUES (100) UNION ALL SELECT value + 1 FROM sequence WHERE value < 998
         )
         SELECT 'txop:' || printf('%032x', value), 'native-transfer-type2-v1',
                'eip155:1', ?, ?, ?, ?, ?,
                'reviewing', NULL, NULL, value + 10, value + 10
         FROM sequence`,
      )
      .run(
        configFingerprint,
        preflightFingerprint,
        signerId,
        signerAddress,
        unsignedTransaction,
      );
    assert.equal((await listTransactionOperations(adapter)).length, 900);

    const admitted = await beginTransactionReview(
      adapter,
      reviewInput(50_000, 2_000),
    );
    assert.equal(admitted.state, "reviewing");
    const retained = await listTransactionOperations(adapter);
    assert.equal(retained.length, 900);
    assert.equal(
      retained.some((operation) => operation.operationId === old.operationId),
      false,
    );
    assert.equal(
      retained.filter((operation) => operation.state === "reviewing").length,
      900,
    );
    database.close();
  });

  test("shared retention skips an Earn-associated terminal outbox row", async () => {
    const { database, adapter } = await setup();
    const earn = await beginTransactionReview(adapter, reviewInput(30, 1));
    await interruptTransactionReview(adapter, {
      operationId: earn.operationId,
      expectedUpdatedAt: 1,
      updatedAt: 2,
    });
    const ordinary = await beginTransactionReview(adapter, reviewInput(31, 2));
    await interruptTransactionReview(adapter, {
      operationId: ordinary.operationId,
      expectedUpdatedAt: 2,
      updatedAt: 3,
    });
    const workflowId = `earnwf:${"e".repeat(32)}`;
    database
      .prepare(
        `INSERT INTO earn_workflows VALUES (?, ?, ?, 'eip155:1', 'ethereum-yvusds-1', 'direct', 'deposit', 'single', '7', 1, ?, 'cancelled', 1, 2)`,
      )
      .run(workflowId, signerId, signerAddress, configFingerprint);
    database
      .prepare(
        `INSERT INTO earn_workflow_steps VALUES (?, 0, 'action', ?, '0x1', ?, ?, 'interrupted', NULL, NULL, NULL, 1, 2)`,
      )
      .run(
        workflowId,
        preflightFingerprint,
        preflightFingerprint,
        earn.operationId,
      );
    database
      .prepare(
        `INSERT INTO transaction_operations (
           operation_id, profile, chain_id, config_fingerprint, preflight_fingerprint,
           signer_id, signer_address, unsigned_transaction, state, raw_transaction, hash,
           created_at, updated_at
         ) WITH RECURSIVE sequence(value) AS (
           VALUES (100) UNION ALL SELECT value + 1 FROM sequence WHERE value < 997
         ) SELECT 'txop:' || printf('%032x', value), 'native-transfer-type2-v1',
                  'eip155:1', ?, ?, ?, ?, ?, 'reviewing', NULL, NULL, value + 10, value + 10
         FROM sequence`,
      )
      .run(
        configFingerprint,
        preflightFingerprint,
        signerId,
        signerAddress,
        unsignedTransaction,
      );
    assert.equal((await listTransactionOperations(adapter)).length, 900);
    await beginTransactionReview(adapter, reviewInput(50_000, 2_000));
    const retained = await listTransactionOperations(adapter);
    assert.equal(retained.length, 900);
    assert.equal(
      retained.some((operation) => operation.operationId === earn.operationId),
      true,
    );
    assert.equal(
      retained.some(
        (operation) => operation.operationId === ordinary.operationId,
      ),
      false,
    );
    assert.equal(
      database.prepare("SELECT operation_id FROM earn_workflow_steps").get()
        ?.operation_id,
      earn.operationId,
    );
    database.close();
  });

  test("shared retention skips an immutable Sweep-associated terminal outbox row", async () => {
    const { database, adapter } = await setup();
    const sweep = await beginTransactionReview(adapter, reviewInput(30, 1));
    await interruptTransactionReview(adapter, {
      operationId: sweep.operationId,
      expectedUpdatedAt: 1,
      updatedAt: 2,
    });
    const ordinary = await beginTransactionReview(adapter, reviewInput(31, 2));
    await interruptTransactionReview(adapter, {
      operationId: ordinary.operationId,
      expectedUpdatedAt: 2,
      updatedAt: 3,
    });
    const sweepId = `sweep:${"d".repeat(32)}`;
    database
      .prepare(
        `INSERT INTO sweep_operations VALUES (
          ?, ?, 'eip155:1', ?, 1, ?, 'retention-evidence', ?, 1, 2, 10_000
        )`,
      )
      .run(
        sweepId,
        signerAddress,
        signerAddress,
        `0x${"d".repeat(64)}`,
        configFingerprint,
      );
    database
      .prepare(
        `INSERT INTO sweep_operation_calls VALUES (?, 0, ?, ?, NULL, NULL, NULL, NULL, 1, 2)`,
      )
      .run(sweepId, `0x${"e".repeat(64)}`, sweep.operationId);
    fillReviewingOperations(database, { from: 100, through: 997 });
    assert.equal((await listTransactionOperations(adapter)).length, 900);

    await beginTransactionReview(adapter, reviewInput(50_000, 2_000));

    const retained = await listTransactionOperations(adapter);
    assert.equal(retained.length, 900);
    assert.equal(
      retained.some((operation) => operation.operationId === sweep.operationId),
      true,
    );
    assert.equal(
      retained.some(
        (operation) => operation.operationId === ordinary.operationId,
      ),
      false,
    );
    assert.equal(
      database
        .prepare(
          "SELECT transaction_operation_id FROM sweep_operation_calls WHERE sweep_id = ?",
        )
        .get(sweepId)?.transaction_operation_id,
      sweep.operationId,
    );
    database.close();
  });

  for (const kind of ["zero-attempt", "terminal-attempt"] as const) {
    test(`retention releases a ${kind} replacement lineage before pruning its source`, async () => {
      const { database, adapter } = await setup();
      const source = await submittedSource(adapter, {
        index: kind === "zero-attempt" ? 40 : 41,
        createdAt: 1,
      });
      const lineage = await admitTransactionReplacementLineage(adapter, {
        originalOperationId: source.operationId,
        createdAt: 10,
      });
      const newerSource = await submittedSource(adapter, {
        index: kind === "zero-attempt" ? 42 : 43,
        createdAt: 20,
        nonce: 8,
      });
      const newerLineage = await admitTransactionReplacementLineage(adapter, {
        originalOperationId: newerSource.operationId,
        createdAt: 30,
      });
      const activeSource = await submittedSource(adapter, {
        index: kind === "zero-attempt" ? 44 : 45,
        createdAt: 40,
        nonce: 9,
      });
      const activeLineage = await admitTransactionReplacementLineage(adapter, {
        originalOperationId: activeSource.operationId,
        createdAt: 50,
      });
      const activeIntent = createEip1559ReplacementIntent({
        kind: "speed-up",
        originalHash: activeLineage.originalHash as never,
        original: activeLineage.original,
        signer: activeLineage.signerAddress,
        configFingerprint: activeLineage.configFingerprint as never,
        observedAtMs: 50,
        expiresAtMs: 1_000,
        originalReceipt: null,
        latestNonce: 9n,
        replacementLifecycle: "available",
        liveSameNonce: [activeLineage.original],
        market: { maxBaseFeePerGas: 90n, maxPriorityFeePerGas: 10n },
        additionalFee: { kind: "none" },
      });
      const activeAttempt = await beginTransactionReplacementAttempt(adapter, {
        attemptId: `txra:${"e".repeat(32)}`,
        lineageId: activeLineage.lineageId,
        intent: activeIntent,
        candidateUnsignedTransactions: [
          activeLineage.original.unsignedSerialized,
        ],
        createdAt: 51,
        updatedAt: 51,
      });
      if (kind === "terminal-attempt") {
        const intent = createEip1559ReplacementIntent({
          kind: "speed-up",
          originalHash: lineage.originalHash as never,
          original: lineage.original,
          signer: lineage.signerAddress,
          configFingerprint: lineage.configFingerprint as never,
          observedAtMs: 10,
          expiresAtMs: 1_000,
          originalReceipt: null,
          latestNonce: 7n,
          replacementLifecycle: "available",
          liveSameNonce: [lineage.original],
          market: { maxBaseFeePerGas: 90n, maxPriorityFeePerGas: 10n },
          additionalFee: { kind: "none" },
        });
        const attempt = await beginTransactionReplacementAttempt(adapter, {
          attemptId: `txra:${"f".repeat(32)}`,
          lineageId: lineage.lineageId,
          intent,
          candidateUnsignedTransactions: [lineage.original.unsignedSerialized],
          createdAt: 11,
          updatedAt: 11,
        });
        await interruptTransactionReplacementAttempt(adapter, {
          attemptId: attempt.attemptId,
          expectedUpdatedAt: attempt.updatedAt,
          updatedAt: 12,
        });
      }
      fillReviewingOperations(database, { from: 100, through: 996 });
      assert.equal((await listTransactionOperations(adapter)).length, 900);

      await beginTransactionReview(adapter, reviewInput(50_000, 2_000));

      assert.equal(
        (await listTransactionOperations(adapter)).some(
          (operation) => operation.operationId === source.operationId,
        ),
        false,
      );
      assert.equal(
        database
          .prepare(
            "SELECT count(*) AS count FROM transaction_replacement_lineages WHERE lineage_id = ?",
          )
          .get(lineage.lineageId)?.count,
        0,
      );
      assert.equal(
        database
          .prepare(
            "SELECT count(*) AS count FROM transaction_replacement_attempts WHERE lineage_id = ?",
          )
          .get(lineage.lineageId)?.count,
        0,
      );
      assert.equal(
        (await listTransactionOperations(adapter)).some(
          (operation) => operation.operationId === newerSource.operationId,
        ),
        true,
      );
      assert.equal(
        database
          .prepare(
            "SELECT count(*) AS count FROM transaction_replacement_lineages WHERE lineage_id = ?",
          )
          .get(newerLineage.lineageId)?.count,
        1,
      );
      assert.equal(
        (await listTransactionOperations(adapter)).some(
          (operation) => operation.operationId === activeSource.operationId,
        ),
        true,
      );
      assert.equal(
        database
          .prepare(
            "SELECT state FROM transaction_replacement_attempts WHERE attempt_id = ?",
          )
          .get(activeAttempt.attemptId)?.state,
        "reviewing",
      );
      database.close();
    });
  }
});
