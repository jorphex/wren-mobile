import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, test } from "node:test";

import type { SQLiteDatabase } from "expo-sqlite";
import { keccak256, Transaction, Wallet } from "ethers";

import {
  migratePublicDatabase,
  PUBLIC_DATABASE_SCHEMA_VERSION,
} from "../adapters/sqlite/migrations";
import {
  beginTransactionReview,
  beginTransactionSubmission,
  interruptTransactionReview,
  listTransactionOperations,
  recordSignedTransaction,
} from "../adapters/sqlite/transactionOperations";
import { initializePublicDatabase } from "./initializePublicDatabase";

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
const signerId = `local:${"ab".repeat(16)}:${signer.address.toLowerCase()}`;
const unsignedTransaction = Transaction.from({
  type: 2,
  chainId: 1,
  nonce: 7,
  to: "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045",
  value: 1n,
  gasLimit: 21_000n,
  maxFeePerGas: 2_000_000_000n,
  maxPriorityFeePerGas: 1_000_000_000n,
  data: "0x",
  accessList: [],
}).unsignedSerialized;
const signed = Transaction.from(unsignedTransaction);
signed.signature = signer.signingKey.sign(signed.unsignedHash);
const rawTransaction = signed.serialized;
const hash = keccak256(rawTransaction);

function reviewInput(index: number, updatedAt: number) {
  return {
    operationId: `txop:${index.toString(16).padStart(32, "0")}`,
    profile: "native-transfer-type2-v1" as const,
    chainId: "eip155:1",
    configFingerprint: `0x${"11".repeat(32)}`,
    preflightFingerprint: `0x${"22".repeat(32)}`,
    signerId,
    signerAddress: signer.address,
    unsignedTransaction,
    createdAt: updatedAt,
    updatedAt,
  };
}

async function setup() {
  const database = new DatabaseSync(":memory:");
  const adapter = sqliteAdapter(database);
  await migratePublicDatabase(adapter);
  return { database, adapter };
}

describe("public database initialization", () => {
  test("runs the complete migration before recovery", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);

    await initializePublicDatabase(adapter, () => 100);

    assert.equal(
      database.prepare("PRAGMA user_version").get()?.user_version,
      PUBLIC_DATABASE_SCHEMA_VERSION,
    );
    assert.equal(
      database
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'transaction_operations'",
        )
        .get()?.name,
      "transaction_operations",
    );
    database.close();
  });

  test("atomically recovers crash-restored reviews and submissions", async () => {
    const { database, adapter } = await setup();
    const reviewing = await beginTransactionReview(adapter, reviewInput(1, 10));

    const signedReview = await beginTransactionReview(
      adapter,
      reviewInput(2, 20),
    );
    const signedOperation = await recordSignedTransaction(adapter, {
      operationId: signedReview.operationId,
      expectedUpdatedAt: signedReview.updatedAt,
      rawTransaction,
      hash,
      updatedAt: 21,
    });

    const terminalReview = await beginTransactionReview(
      adapter,
      reviewInput(3, 30),
    );
    const terminalOperation = await interruptTransactionReview(adapter, {
      operationId: terminalReview.operationId,
      expectedUpdatedAt: terminalReview.updatedAt,
      updatedAt: 31,
    });
    const submissionReview = await beginTransactionReview(
      adapter,
      reviewInput(4, 40),
    );
    const submissionSigned = await recordSignedTransaction(adapter, {
      operationId: submissionReview.operationId,
      expectedUpdatedAt: submissionReview.updatedAt,
      rawTransaction,
      hash,
      updatedAt: 41,
    });
    const submittingOperation = await beginTransactionSubmission(adapter, {
      operationId: submissionSigned.operationId,
      expectedState: "signed",
      expectedUpdatedAt: submissionSigned.updatedAt,
      updatedAt: 42,
    });

    await initializePublicDatabase(adapter, () => 100);

    const operations = await listTransactionOperations(adapter);
    assert.deepEqual(
      operations.find(
        (operation) => operation.operationId === reviewing.operationId,
      ),
      { ...reviewing, state: "interrupted", updatedAt: 100 },
    );
    assert.deepEqual(
      operations.find(
        (operation) => operation.operationId === signedOperation.operationId,
      ),
      signedOperation,
    );
    assert.deepEqual(
      operations.find(
        (operation) => operation.operationId === terminalOperation.operationId,
      ),
      terminalOperation,
    );
    assert.deepEqual(
      operations.find(
        (operation) =>
          operation.operationId === submittingOperation.operationId,
      ),
      {
        ...submittingOperation,
        state: "submission-uncertain",
        updatedAt: 100,
      },
    );
    database.close();
  });

  test("advances beyond a restored future timestamp", async () => {
    const { database, adapter } = await setup();
    const reviewing = await beginTransactionReview(
      adapter,
      reviewInput(4, 1_000),
    );

    await initializePublicDatabase(adapter, () => 100);

    const restored = (await listTransactionOperations(adapter)).find(
      (operation) => operation.operationId === reviewing.operationId,
    );
    assert.equal(restored?.state, "interrupted");
    assert.equal(restored?.updatedAt, 1_001);
    database.close();
  });

  test("does not let an unrelated terminal timestamp block review recovery", async () => {
    const { database, adapter } = await setup();
    const reviewing = await beginTransactionReview(adapter, reviewInput(8, 10));
    const terminalReview = await beginTransactionReview(
      adapter,
      reviewInput(9, 20),
    );
    await interruptTransactionReview(adapter, {
      operationId: terminalReview.operationId,
      expectedUpdatedAt: terminalReview.updatedAt,
      updatedAt: 21,
    });
    database
      .prepare(
        "UPDATE transaction_operations SET updated_at = ? WHERE operation_id = ?",
      )
      .run(Number.MAX_SAFE_INTEGER, terminalReview.operationId);

    await initializePublicDatabase(adapter, () => 100);

    const operations = await listTransactionOperations(adapter);
    assert.equal(
      operations.find(
        (operation) => operation.operationId === reviewing.operationId,
      )?.state,
      "interrupted",
    );
    assert.equal(
      operations.find(
        (operation) => operation.operationId === terminalReview.operationId,
      )?.updatedAt,
      Number.MAX_SAFE_INTEGER,
    );
    database.close();
  });

  test("fails before mutation when a recovery timestamp cannot advance", async () => {
    const { database, adapter } = await setup();
    await beginTransactionReview(adapter, reviewInput(5, 10));
    await beginTransactionReview(
      adapter,
      reviewInput(6, Number.MAX_SAFE_INTEGER),
    );

    await assert.rejects(
      () => initializePublicDatabase(adapter, () => 100),
      /cannot advance safely/,
    );

    assert.deepEqual(
      (await listTransactionOperations(adapter)).map((operation) => ({
        state: operation.state,
        updatedAt: operation.updatedAt,
      })),
      [
        { state: "reviewing", updatedAt: 10 },
        { state: "reviewing", updatedAt: Number.MAX_SAFE_INTEGER },
      ],
    );
    database.close();
  });

  test("does not read the clock or mutate when no crash state is restored", async () => {
    const { database, adapter } = await setup();
    const review = await beginTransactionReview(adapter, reviewInput(7, 50));
    const terminal = await interruptTransactionReview(adapter, {
      operationId: review.operationId,
      expectedUpdatedAt: review.updatedAt,
      updatedAt: 51,
    });

    await initializePublicDatabase(adapter, () => {
      throw new Error("clock must not be read");
    });

    assert.deepEqual(await listTransactionOperations(adapter), [terminal]);
    database.close();
  });
});
