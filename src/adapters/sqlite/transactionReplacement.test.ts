import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, test } from "node:test";

import type { SQLiteDatabase } from "expo-sqlite";
import { keccak256, Transaction, Wallet } from "ethers";

import { createEip1559ReplacementIntent } from "../../domain/eip1559Envelope";
import { migratePublicDatabase } from "./migrations";
import {
  beginTransactionReview,
  beginTransactionSubmission,
  markTransactionSubmitted,
  recordSignedTransaction,
} from "./transactionOperations";
import {
  admitTransactionReplacementLineage,
  beginTransactionReplacementAttempt,
  beginExactTransactionReplacementRetry,
  beginTransactionReplacementSubmission,
  discardRecoveredSignedTransactionReplacementAttempt,
  MAX_TRANSACTION_REPLACEMENT_ATTEMPTS_PER_LINEAGE,
  MAX_TRANSACTION_REPLACEMENT_LINEAGES,
  markTransactionReplacementSubmissionUncertain,
  markTransactionReplacementSubmitted,
  pruneTerminalTransactionReplacementLineagesInTransaction,
  readTransactionReplacementLineage,
  readActiveTransactionReplacementAttempt,
  requireSignedTransactionReplacementResolution,
  recordSignedTransactionReplacementAttempt,
  recordTransactionReplacementOriginalReceipt,
  recordTransactionReplacementReceipt,
  recoverRestoredTransactionReplacementAttempts,
  TRANSACTION_REPLACEMENT_SCHEMA_SQL,
  TransactionReplacementPersistenceError,
  validateTransactionReplacementPersistenceInTransaction,
} from "./transactionReplacement";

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

const signer = new Wallet(
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
);
const signerId =
  "local:" + "ab".repeat(16) + ":" + signer.address.toLowerCase();
const recipient = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
const config = "0x" + "11".repeat(32);
const preflight = "0x" + "22".repeat(32);

function signed(unsignedTransaction: string) {
  const transaction = Transaction.from(unsignedTransaction);
  transaction.signature = signer.signingKey.sign(transaction.unsignedHash);
  return Object.freeze({
    rawTransaction: transaction.serialized,
    hash: keccak256(transaction.serialized),
  });
}

async function setup() {
  const raw = new DatabaseSync(":memory:");
  const database = sqliteAdapter(raw);
  await migratePublicDatabase(database);
  const installed = await database.getFirstAsync<{ readonly name: unknown }>(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'transaction_replacement_lineages'",
  );
  if (installed === null)
    await database.execAsync(TRANSACTION_REPLACEMENT_SCHEMA_SQL);
  const unsigned = Transaction.from({
    type: 2,
    chainId: 1,
    nonce: 7,
    to: recipient,
    value: 1n,
    data: "0x",
    gasLimit: 21_000n,
    maxFeePerGas: 100n,
    maxPriorityFeePerGas: 10n,
    accessList: [],
  }).unsignedSerialized;
  const review = await beginTransactionReview(database, {
    operationId: "txop:" + "01".repeat(16),
    profile: "native-transfer-type2-v1",
    chainId: "eip155:1",
    configFingerprint: config,
    preflightFingerprint: preflight,
    signerId,
    signerAddress: signer.address,
    unsignedTransaction: unsigned,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
  });
  const payload = signed(unsigned);
  const signedSource = await recordSignedTransaction(database, {
    operationId: review.operationId,
    expectedUpdatedAt: review.updatedAt,
    rawTransaction: payload.rawTransaction,
    hash: payload.hash,
    updatedAt: review.updatedAt + 1,
  });
  const submitting = await beginTransactionSubmission(database, {
    operationId: signedSource.operationId,
    expectedState: "signed",
    expectedUpdatedAt: signedSource.updatedAt,
    updatedAt: signedSource.updatedAt + 1,
  });
  await markTransactionSubmitted(database, {
    operationId: submitting.operationId,
    expectedUpdatedAt: submitting.updatedAt,
    updatedAt: submitting.updatedAt + 1,
  });
  const lineage = await admitTransactionReplacementLineage(database, {
    originalOperationId: review.operationId,
    createdAt: 1_700_000_000_100,
  });
  const intent = createEip1559ReplacementIntent({
    kind: "speed-up",
    originalHash: lineage.originalHash as never,
    original: lineage.original,
    signer: lineage.signerAddress,
    configFingerprint: lineage.configFingerprint as never,
    observedAtMs: 1_700_000_000_100,
    expiresAtMs: 1_700_000_030_100,
    originalReceipt: null,
    latestNonce: 7n,
    replacementLifecycle: "available",
    liveSameNonce: [lineage.original],
    market: { maxBaseFeePerGas: 90n, maxPriorityFeePerGas: 10n },
    additionalFee: { kind: "none" },
  });
  return { raw, database, lineage, intent };
}

describe("transaction replacement persistence", () => {
  test("keeps one immutable active pair attempt and its own signed bytes", async () => {
    const { raw, database, lineage, intent } = await setup();
    try {
      const attempt = await beginTransactionReplacementAttempt(database, {
        attemptId: "txra:" + "02".repeat(16),
        lineageId: lineage.lineageId,
        intent,
        candidateUnsignedTransactions: [lineage.original.unsignedSerialized],
        createdAt: 1_700_000_000_101,
        updatedAt: 1_700_000_000_101,
      });
      assert.equal(attempt.state, "reviewing");
      await assert.rejects(
        beginTransactionReplacementAttempt(database, {
          attemptId: "txra:" + "03".repeat(16),
          lineageId: lineage.lineageId,
          intent,
          candidateUnsignedTransactions: [lineage.original.unsignedSerialized],
          createdAt: 1_700_000_000_102,
          updatedAt: 1_700_000_000_102,
        }),
        (error) =>
          error instanceof TransactionReplacementPersistenceError &&
          error.code === "active-replacement",
      );
      const replacementPayload = signed(attempt.replacement.unsignedSerialized);
      const signedAttempt = await recordSignedTransactionReplacementAttempt(
        database,
        {
          attemptId: attempt.attemptId,
          expectedUpdatedAt: attempt.updatedAt,
          rawTransaction: replacementPayload.rawTransaction,
          hash: replacementPayload.hash,
          updatedAt: attempt.updatedAt + 1,
        },
      );
      assert.equal(signedAttempt.hash, replacementPayload.hash);
      const submitting = await beginTransactionReplacementSubmission(database, {
        attemptId: signedAttempt.attemptId,
        expectedUpdatedAt: signedAttempt.updatedAt,
        updatedAt: signedAttempt.updatedAt + 1,
      });
      const uncertain = await markTransactionReplacementSubmissionUncertain(
        database,
        {
          attemptId: submitting.attemptId,
          expectedUpdatedAt: submitting.updatedAt,
          updatedAt: submitting.updatedAt + 1,
        },
      );
      const settled = await recordTransactionReplacementReceipt(database, {
        attemptId: uncertain.attemptId,
        expectedUpdatedAt: uncertain.updatedAt,
        updatedAt: uncertain.updatedAt + 1,
        receipt: {
          transactionHash: replacementPayload.hash,
          blockHash: "0x" + "33".repeat(32),
          blockNumber: "0x7",
          status: 0,
        },
      });
      assert.equal(settled.state, "confirmed");
      assert.equal(settled.receipt?.status, 0);
      assert.equal(
        await readActiveTransactionReplacementAttempt(
          database,
          lineage.lineageId,
        ),
        null,
      );
    } finally {
      raw.close();
    }
  });

  test("recovers review/submission uncertainty without receipt or nonce settlement", async () => {
    const { raw, database, lineage, intent } = await setup();
    try {
      const attempt = await beginTransactionReplacementAttempt(database, {
        attemptId: "txra:" + "04".repeat(16),
        lineageId: lineage.lineageId,
        intent,
        candidateUnsignedTransactions: [lineage.original.unsignedSerialized],
        createdAt: 1_700_000_000_101,
        updatedAt: 1_700_000_000_101,
      });
      const recovered = await recoverRestoredTransactionReplacementAttempts(
        database,
        () => 1_700_000_000_200,
      );
      assert.equal(recovered.length, 1);
      assert.equal(recovered[0]?.attemptId, attempt.attemptId);
      assert.equal(recovered[0]?.state, "interrupted");
      assert.equal(recovered[0]?.receipt, null);
    } finally {
      raw.close();
    }
  });

  test("requires explicit signed-on-restart resolution before a new attempt", async () => {
    const { raw, database, lineage, intent } = await setup();
    try {
      const reviewing = await beginTransactionReplacementAttempt(database, {
        attemptId: "txra:" + "05".repeat(16),
        lineageId: lineage.lineageId,
        intent,
        candidateUnsignedTransactions: [lineage.original.unsignedSerialized],
        createdAt: 1_700_000_000_101,
        updatedAt: 1_700_000_000_101,
      });
      const payload = signed(reviewing.replacement.unsignedSerialized);
      await recordSignedTransactionReplacementAttempt(database, {
        attemptId: reviewing.attemptId,
        expectedUpdatedAt: reviewing.updatedAt,
        rawTransaction: payload.rawTransaction,
        hash: payload.hash,
        updatedAt: reviewing.updatedAt + 1,
      });
      const [recovered] = await recoverRestoredTransactionReplacementAttempts(
        database,
        () => 1_700_000_000_200,
      );
      assert.equal(recovered?.state, "signed-resolution-required");
      await assert.rejects(
        beginTransactionReplacementAttempt(database, {
          attemptId: "txra:" + "06".repeat(16),
          lineageId: lineage.lineageId,
          intent,
          candidateUnsignedTransactions: [lineage.original.unsignedSerialized],
          createdAt: 1_700_000_000_201,
          updatedAt: 1_700_000_000_201,
        }),
        (error) =>
          error instanceof TransactionReplacementPersistenceError &&
          error.code === "active-replacement",
      );
      const discarded =
        await discardRecoveredSignedTransactionReplacementAttempt(database, {
          attemptId: recovered?.attemptId,
          expectedUpdatedAt: recovered?.updatedAt,
          updatedAt: (recovered?.updatedAt ?? 0) + 1,
        });
      assert.equal(discarded.state, "interrupted");
      assert.equal(discarded.rawTransaction, null);
    } finally {
      raw.close();
    }
  });

  test("permits one explicit uncertain retry of identical durable bytes", async () => {
    const { raw, database, lineage, intent } = await setup();
    try {
      const reviewing = await beginTransactionReplacementAttempt(database, {
        attemptId: "txra:" + "08".repeat(16),
        lineageId: lineage.lineageId,
        intent,
        candidateUnsignedTransactions: [lineage.original.unsignedSerialized],
        createdAt: 1_700_000_000_101,
        updatedAt: 1_700_000_000_101,
      });
      const payload = signed(reviewing.replacement.unsignedSerialized);
      const signedAttempt = await recordSignedTransactionReplacementAttempt(
        database,
        {
          attemptId: reviewing.attemptId,
          expectedUpdatedAt: reviewing.updatedAt,
          rawTransaction: payload.rawTransaction,
          hash: payload.hash,
          updatedAt: reviewing.updatedAt + 1,
        },
      );
      const submitting = await beginTransactionReplacementSubmission(database, {
        attemptId: signedAttempt.attemptId,
        expectedUpdatedAt: signedAttempt.updatedAt,
        updatedAt: signedAttempt.updatedAt + 1,
      });
      const uncertain = await markTransactionReplacementSubmissionUncertain(
        database,
        {
          attemptId: submitting.attemptId,
          expectedUpdatedAt: submitting.updatedAt,
          updatedAt: submitting.updatedAt + 1,
        },
      );
      const retrying = await beginExactTransactionReplacementRetry(database, {
        attemptId: uncertain.attemptId,
        expectedUpdatedAt: uncertain.updatedAt,
        updatedAt: uncertain.updatedAt + 1,
      });
      assert.equal(retrying.state, "submitting");
      assert.equal(retrying.submissionRetryCount, 1);
      assert.equal(retrying.rawTransaction, payload.rawTransaction);
      assert.equal(retrying.hash, payload.hash);
      const uncertainAgain =
        await markTransactionReplacementSubmissionUncertain(database, {
          attemptId: retrying.attemptId,
          expectedUpdatedAt: retrying.updatedAt,
          updatedAt: retrying.updatedAt + 1,
        });
      await assert.rejects(
        beginExactTransactionReplacementRetry(database, {
          attemptId: uncertainAgain.attemptId,
          expectedUpdatedAt: uncertainAgain.updatedAt,
          updatedAt: uncertainAgain.updatedAt + 1,
        }),
        (error) =>
          error instanceof TransactionReplacementPersistenceError &&
          error.code === "attempt-state-conflict",
      );
    } finally {
      raw.close();
    }
  });

  test("settles an original-won lineage terminally so recovery cannot retain it active", async () => {
    const { raw, database, lineage, intent } = await setup();
    try {
      const reviewing = await beginTransactionReplacementAttempt(database, {
        attemptId: "txra:" + "0a".repeat(16),
        lineageId: lineage.lineageId,
        intent,
        candidateUnsignedTransactions: [lineage.original.unsignedSerialized],
        createdAt: 1_700_000_000_101,
        updatedAt: 1_700_000_000_101,
      });
      const child = signed(reviewing.replacement.unsignedSerialized);
      const signedAttempt = await recordSignedTransactionReplacementAttempt(
        database,
        {
          attemptId: reviewing.attemptId,
          expectedUpdatedAt: reviewing.updatedAt,
          rawTransaction: child.rawTransaction,
          hash: child.hash,
          updatedAt: reviewing.updatedAt + 1,
        },
      );
      const submitted = await beginTransactionReplacementSubmission(database, {
        attemptId: signedAttempt.attemptId,
        expectedUpdatedAt: signedAttempt.updatedAt,
        updatedAt: signedAttempt.updatedAt + 1,
      });
      const submittedConfirmed = await markTransactionReplacementSubmitted(
        database,
        {
          attemptId: submitted.attemptId,
          expectedUpdatedAt: submitted.updatedAt,
          updatedAt: submitted.updatedAt + 1,
        },
      );
      const originalWon = await recordTransactionReplacementOriginalReceipt(
        database,
        {
          attemptId: submittedConfirmed.attemptId,
          expectedUpdatedAt: submittedConfirmed.updatedAt,
          updatedAt: submittedConfirmed.updatedAt + 1,
          receipt: {
            transactionHash: lineage.originalHash,
            blockHash: "0x" + "ab".repeat(32),
            blockNumber: "0x8",
            status: 1,
          },
        },
      );
      assert.equal(originalWon.state, "original-confirmed");
      assert.equal(originalWon.receipt?.transactionHash, lineage.originalHash);
      assert.equal(
        await readActiveTransactionReplacementAttempt(
          database,
          lineage.lineageId,
        ),
        null,
      );
      assert.deepEqual(
        await recoverRestoredTransactionReplacementAttempts(
          database,
          () => 1_700_000_001_000,
        ),
        [],
      );
      await assert.rejects(
        beginTransactionReplacementAttempt(database, {
          attemptId: "txra:" + "0b".repeat(16),
          lineageId: lineage.lineageId,
          intent,
          candidateUnsignedTransactions: [lineage.original.unsignedSerialized],
          createdAt: 1_700_000_001_001,
          updatedAt: 1_700_000_001_001,
        }),
        (error) =>
          error instanceof TransactionReplacementPersistenceError &&
          error.code === "lineage-resolved",
      );
    } finally {
      raw.close();
    }
  });

  test("settles original receipt from signed resolution without a child submission", async () => {
    const { raw, database, lineage, intent } = await setup();
    try {
      const reviewing = await beginTransactionReplacementAttempt(database, {
        attemptId: "txra:" + "0c".repeat(16),
        lineageId: lineage.lineageId,
        intent,
        candidateUnsignedTransactions: [lineage.original.unsignedSerialized],
        createdAt: 1_700_000_000_101,
        updatedAt: 1_700_000_000_101,
      });
      const child = signed(reviewing.replacement.unsignedSerialized);
      const signedAttempt = await recordSignedTransactionReplacementAttempt(
        database,
        {
          attemptId: reviewing.attemptId,
          expectedUpdatedAt: reviewing.updatedAt,
          rawTransaction: child.rawTransaction,
          hash: child.hash,
          updatedAt: reviewing.updatedAt + 1,
        },
      );
      const resolution = await requireSignedTransactionReplacementResolution(
        database,
        {
          attemptId: signedAttempt.attemptId,
          expectedUpdatedAt: signedAttempt.updatedAt,
          updatedAt: signedAttempt.updatedAt + 1,
        },
      );
      assert.equal(resolution.state, "signed-resolution-required");
      const originalWon = await recordTransactionReplacementOriginalReceipt(
        database,
        {
          attemptId: resolution.attemptId,
          expectedUpdatedAt: resolution.updatedAt,
          updatedAt: resolution.updatedAt + 1,
          receipt: {
            transactionHash: lineage.originalHash,
            blockHash: "0x" + "bc".repeat(32),
            blockNumber: "0x8",
            status: 1,
          },
        },
      );
      assert.equal(originalWon.state, "original-confirmed");
      assert.equal(originalWon.submissionStartedAt, null);
      assert.equal(
        await readActiveTransactionReplacementAttempt(
          database,
          lineage.lineageId,
        ),
        null,
      );
      assert.deepEqual(
        await recoverRestoredTransactionReplacementAttempts(
          database,
          () => 1_700_000_001_000,
        ),
        [],
      );
    } finally {
      raw.close();
    }
  });

  test("publishes a bounded retention budget for source-operation protection", () => {
    assert.equal(MAX_TRANSACTION_REPLACEMENT_LINEAGES, 64);
    assert.equal(MAX_TRANSACTION_REPLACEMENT_ATTEMPTS_PER_LINEAGE, 4);
    assert.ok(
      MAX_TRANSACTION_REPLACEMENT_LINEAGES *
        MAX_TRANSACTION_REPLACEMENT_ATTEMPTS_PER_LINEAGE <=
        256,
    );
  });

  test("validates every bounded lineage and child without opening a transaction", async () => {
    const { raw, database } = await setup();
    try {
      await database.withExclusiveTransactionAsync(async (transaction) => {
        await validateTransactionReplacementPersistenceInTransaction(
          transaction,
        );
      });
    } finally {
      raw.close();
    }
  });

  test("prunes an unstarted terminal lineage without requiring a child row", async () => {
    const { raw, database, lineage } = await setup();
    try {
      let removed: number | undefined;
      await database.withExclusiveTransactionAsync(async (transaction) => {
        removed =
          await pruneTerminalTransactionReplacementLineagesInTransaction(
            transaction,
            1,
          );
      });
      assert.equal(removed, 1);
      assert.equal(
        await readTransactionReplacementLineage(database, lineage.lineageId),
        null,
      );
    } finally {
      raw.close();
    }
  });
});
