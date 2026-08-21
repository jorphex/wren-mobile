import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

import type { SQLiteDatabase } from "expo-sqlite";

import { migratePublicDatabase } from "./migrations";
import { readWalletCallOperationStatus } from "./walletCallOperations";
import { createSqliteWalletCallStatusAdapter } from "./walletCallStatusAdapter";

function sqlite(database: DatabaseSync): SQLiteDatabase {
  const value = {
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
        await operation(value as unknown as SQLiteDatabase);
        database.exec("COMMIT");
      } catch (error) {
        database.exec("ROLLBACK");
        throw error;
      }
    },
  };
  return value as unknown as SQLiteDatabase;
}

test("SQLite wallet-call adapter admits pending and settles only off-chain failure", async () => {
  const source = new DatabaseSync(":memory:");
  const database = sqlite(source);
  await migratePublicDatabase(database);
  let nowSeconds = 1;
  const store = createSqliteWalletCallStatusAdapter(database, {
    nowSeconds: () => nowSeconds,
    randomBytes: async () => new Uint8Array(32).fill(1),
  });
  const scope = {
    topic: "a".repeat(64),
    account: "0xCD2a3d9F938E13CD947Ec05AbC7FE734Df8DD826",
    chainId: "eip155:1" as const,
    authorityExpiresAt: 60,
  };
  const admitted = await store.admit(scope, 1, "bundle");
  assert.equal(admitted.state, "admitted");
  if (admitted.state === "admitted") assert.equal(admitted.status.status, 100);
  nowSeconds = 2;
  const settled = await store.settle(scope, "bundle", 400);
  assert.equal(settled.state, "updated");
  assert.equal(
    (await readWalletCallOperationStatus(database, scope, "bundle", 3))?.status,
    400,
  );
  source.close();
});
