import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

import type { SQLiteDatabase } from "expo-sqlite";

import { MAX_RECENT_RECIPIENTS } from "../../domain/recentRecipients";
import {
  clearRecentRecipients,
  listRecentRecipients,
  recordConfirmedRecentRecipient,
  setRecentRecipientsEnabled,
  subscribeToRecentRecipients,
} from "./recentRecipients";

function adapter(database: DatabaseSync): SQLiteDatabase {
  const value = {
    async getAllAsync(sql: string, parameters?: unknown) {
      const statement = database.prepare(sql);
      return parameters === undefined
        ? statement.all()
        : statement.all(parameters as Record<string, string | number | null>);
    },
    async getFirstAsync(sql: string, parameters?: unknown) {
      const statement = database.prepare(sql);
      return parameters === undefined
        ? statement.get()
        : statement.get(parameters as Record<string, string | number | null>);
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

function candidate(index: number, account = 1, chain = 1) {
  return {
    accountId: `local:${account.toString(16).padStart(32, "0")}:0x${account.toString(16).padStart(40, "0")}`,
    chainId: `eip155:${chain}`,
    address: `0x${index.toString(16).padStart(40, "0")}`,
    confirmedAt: index + 1,
  };
}

test("recent recipients are opt-in, globally capped, scoped at read, and cleared atomically", async () => {
  const database = new DatabaseSync(":memory:");
  database.exec(`
    CREATE TABLE recent_recipient_settings (singleton INTEGER PRIMARY KEY, enabled INTEGER NOT NULL, enabled_at INTEGER);
    INSERT INTO recent_recipient_settings VALUES (1, 0, NULL);
    CREATE TABLE recent_recipients (
      account_id TEXT NOT NULL, chain_id TEXT NOT NULL, address TEXT NOT NULL,
      confirmed_at INTEGER NOT NULL, PRIMARY KEY (account_id, chain_id, address)
    );
  `);
  const sqlite = adapter(database);
  let changes = 0;
  const unsubscribe = subscribeToRecentRecipients(() => {
    changes += 1;
  });
  await setRecentRecipientsEnabled(sqlite, true, 100);
  await recordConfirmedRecentRecipient(sqlite, candidate(98, 9, 1), 200, 99);
  assert.equal(
    database.prepare("SELECT count(*) AS count FROM recent_recipients").get()
      ?.count,
    0,
  );
  await recordConfirmedRecentRecipient(
    sqlite,
    { ...candidate(97, 9, 1), confirmedAt: 200 },
    200,
    99,
  );
  assert.equal(
    database.prepare("SELECT count(*) AS count FROM recent_recipients").get()
      ?.count,
    0,
  );
  for (let index = 1; index <= MAX_RECENT_RECIPIENTS; index += 1) {
    await recordConfirmedRecentRecipient(
      sqlite,
      {
        ...candidate(index, index % 2 === 0 ? 1 : 2, index % 3 === 0 ? 1 : 10),
        confirmedAt: index + 100,
      },
      200,
      index + 100,
    );
  }
  await recordConfirmedRecentRecipient(sqlite, candidate(99, 3, 1), 200, 100);
  assert.equal(
    database.prepare("SELECT count(*) AS count FROM recent_recipients").get()
      ?.count,
    MAX_RECENT_RECIPIENTS,
  );
  assert.deepEqual(
    await listRecentRecipients(
      sqlite,
      candidate(99, 3, 1).accountId,
      "eip155:1",
      200,
    ),
    [
      {
        ...candidate(99, 3, 1),
        address: "0x0000000000000000000000000000000000000063",
      },
    ],
  );
  database
    .prepare(
      "INSERT INTO recent_recipients (account_id, chain_id, address, confirmed_at) VALUES (?, ?, ?, ?)",
    )
    .run(
      candidate(99, 3, 1).accountId,
      "eip155:1",
      "0x00000000000000000000000000000000000000aa",
      201,
    );
  await assert.rejects(() =>
    listRecentRecipients(
      sqlite,
      candidate(99, 3, 1).accountId,
      "eip155:1",
      200,
    ),
  );
  await setRecentRecipientsEnabled(sqlite, false, 200);
  assert.equal(
    database.prepare("SELECT count(*) AS count FROM recent_recipients").get()
      ?.count,
    0,
  );
  await clearRecentRecipients(sqlite);
  unsubscribe();
  assert.ok(changes >= 3);
  database.close();
});
