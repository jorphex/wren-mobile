import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import type { SQLiteDatabase } from "expo-sqlite";

import {
  readAppPrivacyCoverPreference,
  setAppPrivacyCoverPreference,
  subscribeToAppPrivacyCoverPreference,
} from "./appPrivacyCoverPreferences";

function sqliteAdapter(database: DatabaseSync): SQLiteDatabase {
  const adapter = {
    async getAllAsync(sql: string, parameters?: unknown) {
      const statement = database.prepare(sql);
      return parameters === undefined
        ? statement.all()
        : statement.all(parameters as Record<string, string | number | null>);
    },
    async runAsync(sql: string, parameters?: unknown) {
      const statement = database.prepare(sql);
      return parameters === undefined
        ? statement.run()
        : statement.run(parameters as Record<string, string | number | null>);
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

test("persists only the singleton cover preference and signals committed changes", async () => {
  const native = new DatabaseSync(":memory:");
  native.exec(`
    CREATE TABLE app_privacy_cover_settings (
      singleton INTEGER PRIMARY KEY NOT NULL CHECK (singleton = 1),
      preference TEXT NOT NULL CHECK (preference IN ('off', 'on'))
    ) STRICT;
    INSERT INTO app_privacy_cover_settings (singleton, preference) VALUES (1, 'off');
  `);
  const database = sqliteAdapter(native);
  assert.equal(await readAppPrivacyCoverPreference(database), "off");
  let calls = 0;
  const unsubscribe = subscribeToAppPrivacyCoverPreference(() => {
    calls += 1;
  });
  assert.equal(await setAppPrivacyCoverPreference(database, "on"), "on");
  assert.equal(await setAppPrivacyCoverPreference(database, "on"), "on");
  assert.equal(await setAppPrivacyCoverPreference(database, "off"), "off");
  unsubscribe();
  assert.equal(calls, 2);
  await assert.rejects(() => setAppPrivacyCoverPreference(database, "always"));
  native.close();
});

test("fails closed if the singleton row is absent or corrupt", async () => {
  const native = new DatabaseSync(":memory:");
  native.exec(`
    CREATE TABLE app_privacy_cover_settings (
      singleton INTEGER PRIMARY KEY NOT NULL CHECK (singleton = 1),
      preference TEXT NOT NULL
    ) STRICT;
  `);
  const database = sqliteAdapter(native);
  await assert.rejects(() => readAppPrivacyCoverPreference(database));
  native.exec(
    "INSERT INTO app_privacy_cover_settings VALUES (1, 'unexpected')",
  );
  await assert.rejects(() => readAppPrivacyCoverPreference(database));
  native.close();
});
