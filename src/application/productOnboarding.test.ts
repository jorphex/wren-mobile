import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, test } from "node:test";

import type { SQLiteDatabase } from "expo-sqlite";

import { readProductState } from "../adapters/sqlite/productState";
import { migratePublicDatabase } from "../adapters/sqlite/migrations";
import {
  completeProductOnboarding,
  subscribeToProductState,
} from "./productOnboarding";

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

describe("product onboarding", () => {
  test("publishes only after durable completion without retaining a route", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    let notifications = 0;
    const events: unknown[] = [];
    const unsubscribe = subscribeToProductState((event) => {
      notifications += 1;
      events.push(event);
    });
    try {
      assert.deepEqual(
        await completeProductOnboarding(adapter, {
          entryTarget: "add-watch",
          now: () => 7,
        }),
        {
          onboarding: "complete",
          completedAt: 7,
        },
      );
      assert.equal(notifications, 1);
      assert.deepEqual(events, [{ entryTarget: "add-watch" }]);
      assert.deepEqual(await readProductState(adapter), {
        onboarding: "complete",
        completedAt: 7,
      });
    } finally {
      unsubscribe();
      database.close();
    }
  });
});
