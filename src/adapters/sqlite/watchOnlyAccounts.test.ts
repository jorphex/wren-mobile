import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, test } from "node:test";

import type { SQLiteDatabase } from "expo-sqlite";

import {
  decodeWatchOnlyAccountRow,
  listWatchOnlyAccounts,
  saveWatchOnlyAccount,
} from "./watchOnlyAccounts";
import { createWatchOnlyAccount } from "../../domain/account";
import { migratePublicDatabase } from "./migrations";

function sqliteAdapter(database: DatabaseSync): SQLiteDatabase {
  const adapter = {
    async execAsync(sql: string) {
      database.exec(sql);
    },
    async getFirstAsync(
      sql: string,
      parameters?: Record<string, string | number | null>,
    ) {
      return database.prepare(sql).get(parameters ?? {});
    },
    async getAllAsync(
      sql: string,
      parameters?: Record<string, string | number | null>,
    ) {
      return database.prepare(sql).all(parameters ?? {});
    },
    async runAsync(
      sql: string,
      parameters?: Record<string, string | number | null>,
    ) {
      return database.prepare(sql).run(parameters ?? {});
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

describe("persisted watch-only accounts", () => {
  test("revalidates public state read from SQLite", () => {
    assert.deepEqual(
      decodeWatchOnlyAccountRow({
        id: "watch:0x000000000000000000000000000000000000dead",
        type: "watch",
        address: "0x000000000000000000000000000000000000dEaD",
      }),
      {
        id: "watch:0x000000000000000000000000000000000000dead",
        type: "watch",
        address: "0x000000000000000000000000000000000000dEaD",
      },
    );
  });

  test("rejects type and identity corruption", () => {
    assert.throws(() =>
      decodeWatchOnlyAccountRow({
        id: "watch:0x000000000000000000000000000000000000dead",
        type: "seed",
        address: "0x000000000000000000000000000000000000dEaD",
      }),
    );
    assert.throws(() =>
      decodeWatchOnlyAccountRow({
        id: "watch:0x0000000000000000000000000000000000000000",
        type: "watch",
        address: "0x000000000000000000000000000000000000dEaD",
      }),
    );
  });

  test("does not feed secret-account rows through the watch-only decoder", async () => {
    let query = "";
    const database = {
      async getAllAsync(sql: string) {
        query = sql;
        return [];
      },
    } as unknown as SQLiteDatabase;
    await listWatchOnlyAccounts(database);
    assert.match(query, /WHERE type = 'watch'/);
  });

  test("revalidates idempotent admission and rejects a conflicting row", async () => {
    const account = createWatchOnlyAccount(
      "0x000000000000000000000000000000000000dEaD",
    );
    const sqlite = new DatabaseSync(":memory:");
    const validDatabase = sqliteAdapter(sqlite);
    await migratePublicDatabase(validDatabase);
    await saveWatchOnlyAccount(validDatabase, account);
    await saveWatchOnlyAccount(validDatabase, account);

    sqlite.exec("PRAGMA foreign_keys = OFF");
    sqlite
      .prepare("UPDATE accounts SET address = ? WHERE id = ?")
      .run("0x0000000000000000000000000000000000000001", account.id);
    await assert.rejects(() => saveWatchOnlyAccount(validDatabase, account));
    sqlite.close();
  });
});
