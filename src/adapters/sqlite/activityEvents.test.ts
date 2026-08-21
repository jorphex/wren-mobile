import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, test } from "node:test";

import type { SQLiteDatabase } from "expo-sqlite";
import { Wallet } from "ethers";

import {
  clearSupplementalActivityHistory,
  listWalletConnectActivityEvents,
  recordWalletConnectActivityEvent,
} from "./activityEvents";
import { migratePublicDatabase } from "./migrations";

function adapter(raw: DatabaseSync): SQLiteDatabase {
  const database = {
    async execAsync(sql: string) {
      raw.exec(sql);
    },
    async runAsync(sql: string, parameters?: unknown) {
      return parameters === undefined
        ? raw.prepare(sql).run()
        : raw
            .prepare(sql)
            .run(parameters as Record<string, string | number | null>);
    },
    async getFirstAsync(sql: string, parameters?: unknown) {
      return parameters === undefined
        ? raw.prepare(sql).get()
        : raw
            .prepare(sql)
            .get(parameters as Record<string, string | number | null>);
    },
    async getAllAsync(sql: string, parameters?: unknown) {
      return parameters === undefined
        ? raw.prepare(sql).all()
        : raw
            .prepare(sql)
            .all(parameters as Record<string, string | number | null>);
    },
    async withExclusiveTransactionAsync(
      operation: (transaction: SQLiteDatabase) => Promise<void>,
    ) {
      raw.exec("BEGIN EXCLUSIVE");
      try {
        await operation(database as unknown as SQLiteDatabase);
        raw.exec("COMMIT");
      } catch (error) {
        raw.exec("ROLLBACK");
        throw error;
      }
    },
  };
  return database as unknown as SQLiteDatabase;
}

describe("WalletConnect Activity projection", () => {
  test("retains only minimal settled facts and clear leaves discovery cursor", async () => {
    const raw = new DatabaseSync(":memory:");
    const database = adapter(raw);
    await migratePublicDatabase(database);
    const address = Wallet.createRandom().address;
    const accountId = `local:${"1".repeat(32)}:${address.toLowerCase()}`;
    raw.exec(`INSERT INTO accounts (id, type, address, vault_id, derivation_path, created_at)
      VALUES ('${accountId}', 'watch', '${address}', NULL, NULL, 1);`);
    await recordWalletConnectActivityEvent(database, {
      eventId: `wcevt:${"a".repeat(32)}`,
      accountId,
      accountAddress: address,
      chainId: "eip155:1",
      methodClass: "personal-sign",
      outcome: "approved",
      occurredAtMs: 1,
    });
    assert.deepEqual(await listWalletConnectActivityEvents(database), [
      {
        activityId: `wcevt:${"a".repeat(32)}`,
        accountId,
        accountAddress: address,
        chainId: "eip155:1",
        methodClass: "personal-sign",
        outcome: "approved",
        occurredAtMs: 1,
      },
    ]);
    raw.exec(`INSERT INTO incoming_erc20_activity_cursors (
      account_id, account_address, chain_id, config_fingerprint, next_block_number, updated_at
    ) VALUES ('${accountId}', '${address}', 'eip155:1', '0x${"b".repeat(64)}', '0x1', 1);`);
    await clearSupplementalActivityHistory(database);
    assert.equal(
      raw
        .prepare("SELECT count(*) AS count FROM wallet_connect_request_events")
        .get()?.count,
      0,
    );
    assert.equal(
      raw
        .prepare(
          "SELECT count(*) AS count FROM incoming_erc20_activity_cursors",
        )
        .get()?.count,
      1,
    );
    raw.close();
  });

  test("rejects a projection that tries to carry invalid durable identity", async () => {
    const raw = new DatabaseSync(":memory:");
    const database = adapter(raw);
    await migratePublicDatabase(database);
    await assert.rejects(() =>
      recordWalletConnectActivityEvent(database, {
        eventId: "wcevt:not-a-random-id",
        accountId: "account",
        accountAddress: "0x0000000000000000000000000000000000000000",
        chainId: "eip155:1",
        methodClass: "accounts",
        outcome: "approved",
        occurredAtMs: 1,
      }),
    );
    raw.close();
  });
});
