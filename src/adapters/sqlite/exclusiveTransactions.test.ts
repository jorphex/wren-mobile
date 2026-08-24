import assert from "node:assert/strict";
import { describe, test } from "node:test";

import type { SQLiteDatabase } from "expo-sqlite";

import { runForeignKeyExclusiveTransaction } from "./exclusiveTransactions";

function connection(options?: {
  readonly foreignKeys?: unknown;
  readonly rollbackFails?: boolean;
  readonly closeFails?: boolean;
}) {
  const calls: string[] = [];
  const database = {
    async execAsync(sql: string) {
      calls.push(sql);
      if (sql === "ROLLBACK" && options?.rollbackFails) {
        throw new Error("rollback failed");
      }
    },
    async getFirstAsync(sql: string) {
      calls.push(sql);
      return { foreign_keys: options?.foreignKeys ?? 1 };
    },
    async closeAsync() {
      calls.push("CLOSE");
      if (options?.closeFails) throw new Error("close failed");
    },
  } as unknown as SQLiteDatabase;
  return { database, calls };
}

describe("Expo exclusive SQLite transaction boundary", () => {
  test("enables and verifies foreign keys before beginning", async () => {
    const opened = connection();
    await runForeignKeyExclusiveTransaction(
      {} as SQLiteDatabase,
      async (transaction) => {
        assert.equal(transaction, opened.database);
        opened.calls.push("TASK");
      },
      async () => opened.database,
    );
    assert.deepEqual(opened.calls, [
      "PRAGMA foreign_keys = ON",
      "PRAGMA foreign_keys",
      "BEGIN",
      "TASK",
      "COMMIT",
      "CLOSE",
    ]);
  });

  test("fails before work when a private connection cannot enforce foreign keys", async () => {
    const opened = connection({ foreignKeys: 0 });
    await assert.rejects(
      runForeignKeyExclusiveTransaction(
        {} as SQLiteDatabase,
        async () => {
          throw new Error("task must not run");
        },
        async () => opened.database,
      ),
      /foreign keys are unavailable/,
    );
    assert.deepEqual(opened.calls, [
      "PRAGMA foreign_keys = ON",
      "PRAGMA foreign_keys",
      "CLOSE",
    ]);
  });

  test("rolls back and preserves the task failure", async () => {
    const opened = connection({ rollbackFails: true, closeFails: true });
    await assert.rejects(
      runForeignKeyExclusiveTransaction(
        {} as SQLiteDatabase,
        async () => {
          throw new Error("task failed");
        },
        async () => opened.database,
      ),
      /task failed/,
    );
    assert.deepEqual(opened.calls.slice(-2), ["ROLLBACK", "CLOSE"]);
  });
});
