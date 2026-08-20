import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, test } from "node:test";

import type { SQLiteDatabase } from "expo-sqlite";

import { migratePublicDatabase } from "./migrations";
import { completePersistedOnboarding, readProductState } from "./productState";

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

describe("persisted product state", () => {
  test("remains returning when every account is removed", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);

    assert.deepEqual(await readProductState(adapter), {
      onboarding: "fresh",
      completedAt: null,
    });
    assert.deepEqual(await completePersistedOnboarding(adapter, () => 123), {
      onboarding: "complete",
      completedAt: 123,
    });
    database.exec("DELETE FROM accounts");
    assert.deepEqual(await readProductState(adapter), {
      onboarding: "complete",
      completedAt: 123,
    });
    database.close();
  });

  test("rejects corrupt persisted rows instead of treating them as fresh", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    database.exec("PRAGMA ignore_check_constraints = ON");
    database.exec(
      "UPDATE product_state SET onboarding_state = 'complete', onboarding_completed_at = NULL",
    );
    database.exec("PRAGMA ignore_check_constraints = OFF");
    await assert.rejects(() => readProductState(adapter));
    database.close();
  });
});
