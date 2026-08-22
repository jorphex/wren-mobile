import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

import type { SQLiteDatabase } from "expo-sqlite";

import { listWatchOnlyAccounts } from "../adapters/sqlite/watchOnlyAccounts";
import { migratePublicDatabase } from "../adapters/sqlite/migrations";
import { createWatchOnlyAccount } from "../domain/account";
import { subscribeToAccountRegistry } from "./accountRegistryEvents";
import { withAccountMutationGate } from "./accountMutationGate";
import { admitWatchOnlyAccount } from "./watchAccountAdmission";

const allowWatchAdmission = async () => {};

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

test("watch admission serializes and blocks a second admission until activation settles", async () => {
  const sqlite = new DatabaseSync(":memory:");
  const database = sqliteAdapter(sqlite);
  await migratePublicDatabase(database);
  const first = createWatchOnlyAccount(
    "0x000000000000000000000000000000000000dEaD",
  );
  const second = createWatchOnlyAccount(
    "0x000000000000000000000000000000000000bEEF",
  );
  let notifications = 0;
  const unsubscribe = subscribeToAccountRegistry(() => {
    notifications += 1;
  });

  try {
    const results = await Promise.allSettled([
      admitWatchOnlyAccount(
        database,
        first,
        "First",
        undefined,
        allowWatchAdmission,
      ),
      admitWatchOnlyAccount(
        database,
        second,
        "Second",
        undefined,
        allowWatchAdmission,
      ),
    ]);
    assert.equal(results[0]?.status, "fulfilled");
    assert.equal(results[1]?.status, "rejected");
  } finally {
    unsubscribe();
  }

  assert.deepEqual(await listWatchOnlyAccounts(database), [first]);
  assert.equal(notifications, 1);
  sqlite.close();
});

test("a failed watch admission does not publish and releases the shared gate", async () => {
  const account = createWatchOnlyAccount(
    "0x000000000000000000000000000000000000dEaD",
  );
  const database = {
    async withExclusiveTransactionAsync() {
      throw new Error("cancelled");
    },
  } as unknown as SQLiteDatabase;
  let notifications = 0;
  const unsubscribe = subscribeToAccountRegistry(() => {
    notifications += 1;
  });

  try {
    await assert.rejects(
      admitWatchOnlyAccount(
        database,
        account,
        undefined,
        undefined,
        allowWatchAdmission,
      ),
      /cancelled/u,
    );
  } finally {
    unsubscribe();
  }
  assert.equal(notifications, 0);

  let laterMutationRan = false;
  await withAccountMutationGate(async () => {
    laterMutationRan = true;
  });
  assert.equal(laterMutationRan, true);
});

test("watch admission checks native recovery before any SQLite write", async () => {
  const account = createWatchOnlyAccount(
    "0x000000000000000000000000000000000000dEaD",
  );
  let wrote = false;
  const database = {
    async withExclusiveTransactionAsync(
      operation: (transaction: SQLiteDatabase) => Promise<void>,
    ) {
      await operation({
        async getAllAsync() {
          return [];
        },
        async runAsync() {
          wrote = true;
          return { changes: 1 };
        },
      } as unknown as SQLiteDatabase);
    },
  } as unknown as SQLiteDatabase;

  await assert.rejects(
    admitWatchOnlyAccount(database, account, undefined, undefined, async () => {
      throw new Error("recovery-required");
    }),
    /recovery-required/u,
  );
  assert.equal(wrote, false);
});
