import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, test } from "node:test";

import type { SQLiteDatabase } from "expo-sqlite";
import { keccak256, Transaction, Wallet } from "ethers";

import { migratePublicDatabase } from "./migrations";
import {
  readTransactionNotificationPreference,
  reserveTerminalTransactionNotification,
  setTransactionNotificationPreference,
  subscribeToTransactionNotificationPreference,
} from "./transactionNotificationPreference";
import {
  beginTransactionReview,
  recordSignedTransaction,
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

const signer = new Wallet(
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
);
const operationId = `txop:${"1".repeat(32)}`;
const unsigned = Transaction.from({
  type: 2,
  chainId: 1,
  nonce: 1,
  to: "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045",
  value: 1n,
  gasLimit: 21_000n,
  maxFeePerGas: 2_000_000_000n,
  maxPriorityFeePerGas: 1_000_000_000n,
  data: "0x",
  accessList: [],
}).unsignedSerialized;
const signed = Transaction.from(unsigned);
signed.signature = signer.signingKey.sign(signed.unsignedHash);
const raw = signed.serialized;
const hash = keccak256(raw);

describe("SQLite transaction notification preferences", () => {
  test("defaults off and publishes only committed preference changes", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    let changes = 0;
    const unsubscribe = subscribeToTransactionNotificationPreference(() => {
      changes += 1;
    });

    assert.deepEqual(await readTransactionNotificationPreference(adapter), {
      preference: "off",
      enabledAtMs: null,
    });
    assert.deepEqual(
      await setTransactionNotificationPreference(adapter, "off", 10),
      { preference: "off", enabledAtMs: null },
    );
    assert.equal(changes, 0);
    assert.deepEqual(
      await setTransactionNotificationPreference(adapter, "on", 10),
      { preference: "on", enabledAtMs: 10 },
    );
    assert.equal(changes, 1);
    assert.deepEqual(
      await setTransactionNotificationPreference(adapter, "on", 20),
      { preference: "on", enabledAtMs: 10 },
    );
    assert.equal(changes, 1);
    unsubscribe();
    assert.deepEqual(
      await setTransactionNotificationPreference(adapter, "off", 11),
      { preference: "off", enabledAtMs: null },
    );
    assert.equal(changes, 1);
    assert.deepEqual(
      await setTransactionNotificationPreference(adapter, "on", 12),
      { preference: "on", enabledAtMs: 12 },
    );
    await assert.rejects(() =>
      setTransactionNotificationPreference(adapter, "enabled"),
    );
    await assert.rejects(() =>
      setTransactionNotificationPreference(adapter, "on", 0),
    );
    database.close();
  });

  test("reserves an exact stored operation outcome once", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    const review = await beginTransactionReview(adapter, {
      operationId,
      profile: "native-transfer-type2-v1",
      chainId: "eip155:1",
      configFingerprint: `0x${"1".repeat(64)}`,
      preflightFingerprint: `0x${"2".repeat(64)}`,
      signerId: `local:${"3".repeat(32)}:${signer.address.toLowerCase()}`,
      signerAddress: signer.address,
      unsignedTransaction: unsigned,
      createdAt: 1,
      updatedAt: 1,
    });
    await recordSignedTransaction(adapter, {
      operationId,
      expectedUpdatedAt: review.updatedAt,
      rawTransaction: raw,
      hash,
      updatedAt: 2,
    });
    const reservation = {
      operationId: operationId as `txop:${string}`,
      hash: hash as `0x${string}`,
      terminalStatus: "confirmed" as const,
      reservedAtMs: 3,
    };
    assert.equal(
      await reserveTerminalTransactionNotification(adapter, reservation),
      true,
    );
    assert.equal(
      await reserveTerminalTransactionNotification(adapter, reservation),
      false,
    );
    await assert.rejects(() =>
      reserveTerminalTransactionNotification(adapter, {
        ...reservation,
        hash: `0x${"0".repeat(64)}`,
      }),
    );
    assert.equal(
      database
        .prepare(
          "SELECT count(*) AS count FROM transaction_notification_reservations",
        )
        .get()?.count,
      1,
    );
    database
      .prepare("DELETE FROM transaction_operations WHERE operation_id = ?")
      .run(operationId);
    assert.equal(
      database
        .prepare(
          "SELECT count(*) AS count FROM transaction_notification_reservations",
        )
        .get()?.count,
      0,
    );
    database.close();
  });
});
