import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { SQLiteDatabase } from "expo-sqlite";

import { migratePublicDatabase } from "./migrations";
import {
  hasSubmittedOutboundTarget,
  rememberSubmittedOutboundTarget,
} from "./outboundTargetMemory";

const ACCOUNT = `local:${"1".repeat(32)}:0x000000000000000000000000000000000000dead`;
const TARGET = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";

function adapter(sqlite: DatabaseSync): SQLiteDatabase {
  const value = {
    async execAsync(sql: string) {
      sqlite.exec(sql);
    },
    async runAsync(sql: string, parameters?: unknown) {
      const statement = sqlite.prepare(sql);
      return parameters === undefined
        ? statement.run()
        : statement.run(parameters as Record<string, string | number | null>);
    },
    async getFirstAsync(sql: string, parameters?: unknown) {
      const statement = sqlite.prepare(sql);
      return parameters === undefined
        ? statement.get()
        : statement.get(parameters as Record<string, string | number | null>);
    },
    async getAllAsync(sql: string, parameters?: unknown) {
      const statement = sqlite.prepare(sql);
      return parameters === undefined
        ? statement.all()
        : statement.all(parameters as Record<string, string | number | null>);
    },
    async withExclusiveTransactionAsync(
      operation: (transaction: SQLiteDatabase) => Promise<void>,
    ) {
      sqlite.exec("BEGIN EXCLUSIVE");
      try {
        await operation(value as unknown as SQLiteDatabase);
        sqlite.exec("COMMIT");
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
  };
  return value as unknown as SQLiteDatabase;
}

test("outbound target memory is absent until submitted settlement and stores no plaintext target", async () => {
  const sqlite = new DatabaseSync(":memory:");
  const database = adapter(sqlite);
  await migratePublicDatabase(database);
  sqlite.exec(`
    INSERT INTO vaults VALUES ('${"1".repeat(32)}', 'private-key', 1, NULL);
    INSERT INTO accounts VALUES ('${ACCOUNT}', 'private-key', '0x000000000000000000000000000000000000dEaD', '${"1".repeat(32)}', NULL, 1);
  `);
  const input = {
    accountId: ACCOUNT,
    chainId: "eip155:1",
    profile: "native-transfer-type2-v1" as const,
    targetAddress: TARGET,
  };
  assert.equal(await hasSubmittedOutboundTarget(database, input), false);
  await rememberSubmittedOutboundTarget(database, {
    ...input,
    submittedAtMs: 1,
  });
  assert.equal(await hasSubmittedOutboundTarget(database, input), true);
  const row = sqlite
    .prepare("SELECT target_hash FROM outbound_target_memory")
    .get() as { target_hash: string };
  assert.match(row.target_hash, /^0x[0-9a-f]{64}$/);
  assert.equal(JSON.stringify(row).includes(TARGET.toLowerCase()), false);
});

test("outbound target memory canonicalizes a lowercase ERC-20 calldata recipient", async () => {
  const sqlite = new DatabaseSync(":memory:");
  const database = adapter(sqlite);
  await migratePublicDatabase(database);
  sqlite.exec(`
    INSERT INTO vaults VALUES ('${"1".repeat(32)}', 'private-key', 1, NULL);
    INSERT INTO accounts VALUES ('${ACCOUNT}', 'private-key', '0x000000000000000000000000000000000000dEaD', '${"1".repeat(32)}', NULL, 1);
  `);
  const input = {
    accountId: ACCOUNT,
    chainId: "eip155:1",
    profile: "erc20-transfer-type2-v1" as const,
    targetAddress: TARGET.toLowerCase(),
  };
  await rememberSubmittedOutboundTarget(database, {
    ...input,
    submittedAtMs: 1,
  });
  assert.equal(await hasSubmittedOutboundTarget(database, input), true);
});

test("outbound target memory fails closed if live storage is already over capacity", async () => {
  const sqlite = new DatabaseSync(":memory:");
  const database = adapter(sqlite);
  await migratePublicDatabase(database);
  sqlite.exec(`
    INSERT INTO vaults VALUES ('${"1".repeat(32)}', 'private-key', 1, NULL);
    INSERT INTO accounts VALUES ('${ACCOUNT}', 'private-key', '0x000000000000000000000000000000000000dEaD', '${"1".repeat(32)}', NULL, 1);
  `);
  const insert = sqlite.prepare(`
    INSERT INTO outbound_target_memory (
      account_id, chain_id, profile, target_hash, first_submitted_at, last_submitted_at
    ) VALUES (?, 'eip155:1', 'native-transfer-type2-v1', ?, 1, 1)
  `);
  for (let index = 0; index <= 1_000; index += 1) {
    insert.run(ACCOUNT, `0x${index.toString(16).padStart(64, "0")}`);
  }
  const input = {
    accountId: ACCOUNT,
    chainId: "eip155:1",
    profile: "native-transfer-type2-v1" as const,
    targetAddress: TARGET,
  };
  await assert.rejects(() => hasSubmittedOutboundTarget(database, input));
  await assert.rejects(() =>
    rememberSubmittedOutboundTarget(database, { ...input, submittedAtMs: 2 }),
  );
  assert.equal(
    (
      sqlite
        .prepare("SELECT count(*) AS count FROM outbound_target_memory")
        .get() as { count: number }
    ).count,
    1_001,
  );
});
