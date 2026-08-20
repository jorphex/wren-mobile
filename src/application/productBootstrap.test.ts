import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, test } from "node:test";

import type { SQLiteDatabase } from "expo-sqlite";

import { completePersistedOnboarding } from "../adapters/sqlite/productState";
import {
  bootstrapProduct,
  bootstrapProductForProvider,
} from "./productBootstrap";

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

describe("product bootstrap", () => {
  test("has a deterministic fresh-or-returning decision", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    assert.deepEqual(await bootstrapProduct(adapter), {
      productState: { onboarding: "fresh", completedAt: null },
    });
    await completePersistedOnboarding(adapter, () => 25);
    assert.deepEqual(await bootstrapProduct(adapter), {
      productState: { onboarding: "complete", completedAt: 25 },
    });
    database.close();
  });

  test("closes the provider-owned handle before exposing initialization failure", async () => {
    const failure = new Error("migration failed");
    let closes = 0;
    const database = {
      async closeAsync() {
        closes += 1;
        throw new Error("close failed");
      },
    } as unknown as SQLiteDatabase;

    await assert.rejects(
      () =>
        bootstrapProductForProvider(database, async () => {
          throw failure;
        }),
      (error) => error === failure,
    );
    assert.equal(closes, 1);
  });
});
