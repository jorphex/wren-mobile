import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import type { SQLiteDatabase } from "expo-sqlite";

import { createWatchOnlyAccount } from "../../domain/account";
import { migratePublicDatabase } from "./migrations";
import { listAccountProfiles, saveAccountLabel } from "./accountProfiles";
import {
  removeWatchOnlyAccount,
  saveWatchOnlyAccount,
} from "./watchOnlyAccounts";

function adapter(database: DatabaseSync): SQLiteDatabase {
  const sqlite = {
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
        await operation(sqlite as unknown as SQLiteDatabase);
        database.exec("COMMIT");
      } catch (error) {
        database.exec("ROLLBACK");
        throw error;
      }
    },
  };
  return sqlite as unknown as SQLiteDatabase;
}

test("stores labels outside account authority and cascades them on removal", async () => {
  const native = new DatabaseSync(":memory:");
  const database = adapter(native);
  await migratePublicDatabase(database);
  const account = createWatchOnlyAccount(
    "0x0000000000000000000000000000000000000001",
  );
  await saveWatchOnlyAccount(database, account, "  Treasury   watch  ");
  assert.equal(
    (await listAccountProfiles(database)).get(account.id)?.label,
    "Treasury watch",
  );

  await saveAccountLabel(database, account.id, "Cold treasury");
  assert.equal(
    (await listAccountProfiles(database)).get(account.id)?.label,
    "Cold treasury",
  );
  assert.equal(
    (await removeWatchOnlyAccount(database, account)).outcome,
    "removed",
  );
  assert.equal((await listAccountProfiles(database)).size, 0);
  native.close();
});
