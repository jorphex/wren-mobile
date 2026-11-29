import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, test } from "node:test";

import type { SQLiteDatabase } from "expo-sqlite";

import { createEvmChain } from "../../domain/chain";
import {
  deleteCustomEvmChain,
  listEvmChainConfigs,
  readSelectedEvmChainConfig,
  readEvmChainRegistry,
  readEvmChainRegistryInTransaction,
  readSigningRpcQualifications,
  saveEvmChainConfig,
  setEvmChainEnabled,
  setSelectedEvmChain,
} from "./chains";
import { migratePublicDatabase } from "./migrations";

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

function customChain(enabled = true) {
  return createEvmChain({
    id: "eip155:31337",
    name: "Local chain",
    nativeCurrency: { name: "Local Ether", symbol: "LETH", decimals: 18 },
    explorer: "https://explorer.local.example",
    rpcEndpoints: [
      { id: "first", url: "https://first.local.example", enabled },
      { id: "second", url: "https://second.local.example", enabled: false },
    ],
    source: "custom",
    enabled,
    testnet: true,
  });
}

describe("SQLite EVM chain repository", () => {
  test("round-trips exact ordered public configuration", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    const custom = customChain();

    await saveEvmChainConfig(adapter, custom);
    const saved = (await listEvmChainConfigs(adapter)).find(
      (chain) => chain.id === custom.id,
    );

    assert.deepEqual(saved, custom);
    assert.deepEqual(
      database
        .prepare(
          "SELECT endpoint_id, position FROM rpc_endpoints WHERE chain_id = ? ORDER BY position",
        )
        .all(custom.id)
        .map((row) => ({
          endpoint_id: row.endpoint_id,
          position: row.position,
        })),
      [
        { endpoint_id: "first", position: 0 },
        { endpoint_id: "second", position: 1 },
      ],
    );
    database.close();
  });

  test("returns a frozen registry snapshot with its selected chain", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    await saveEvmChainConfig(adapter, customChain());

    const registry = await readEvmChainRegistry(adapter);
    assert.ok(Object.isFrozen(registry));
    assert.ok(Object.isFrozen(registry.chains));
    assert.equal(registry.selected.id, "eip155:1");
    assert.equal(
      registry.chains.find((chain) => chain.id === registry.selected.id),
      registry.selected,
    );
    database.close();
  });

  test("reads a validated registry inside a caller-owned exclusive transaction", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    let selectedId: string | undefined;
    await adapter.withExclusiveTransactionAsync(async (transaction) => {
      selectedId = (await readEvmChainRegistryInTransaction(transaction))
        .selected.id;
    });
    assert.equal(selectedId, "eip155:1");
    database.close();
  });

  test("only permits selecting enabled existing chains and preserves selection invariants", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    await saveEvmChainConfig(adapter, customChain());
    assert.equal(await setSelectedEvmChain(adapter, "eip155:31337"), true);
    assert.equal(
      (await readSelectedEvmChainConfig(adapter)).id,
      "eip155:31337",
    );
    let fenced = false;
    assert.equal(
      await setSelectedEvmChain(adapter, "eip155:31337", () => {
        fenced = true;
      }),
      false,
    );
    assert.equal(fenced, true);

    await setEvmChainEnabled(adapter, "eip155:31337", false);
    assert.equal((await readSelectedEvmChainConfig(adapter)).id, "eip155:1");
    await assert.rejects(() => setSelectedEvmChain(adapter, "eip155:8453"));
    await assert.rejects(() => setEvmChainEnabled(adapter, "eip155:1", false));
    await setEvmChainEnabled(adapter, "eip155:8453", true);
    await setEvmChainEnabled(adapter, "eip155:1", false);
    assert.equal((await readSelectedEvmChainConfig(adapter)).id, "eip155:8453");
    assert.equal(
      database
        .prepare("SELECT enabled FROM chains WHERE id = 'eip155:31337'")
        .get()?.enabled,
      0,
    );
    database.close();
  });

  test("rejects malformed/corrupt persisted rows instead of returning them", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    database.exec(
      "UPDATE rpc_endpoints SET url = 'http://not-https.example' WHERE chain_id = 'eip155:1'",
    );

    await assert.rejects(() => listEvmChainConfigs(adapter));
    await assert.rejects(() => readSelectedEvmChainConfig(adapter));
    database.close();
  });

  test("validates a full target config before selection or fallback", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    await saveEvmChainConfig(adapter, customChain());
    await setSelectedEvmChain(adapter, "eip155:31337");
    database.exec(
      "UPDATE rpc_endpoints SET url = 'http://invalid-mainnet.example' WHERE chain_id = 'eip155:1'",
    );

    await assert.rejects(() => setSelectedEvmChain(adapter, "eip155:1"));
    await assert.rejects(() =>
      setEvmChainEnabled(adapter, "eip155:31337", false),
    );
    assert.equal(
      database.prepare("SELECT selected_chain_id FROM wallet_settings").get()
        ?.selected_chain_id,
      "eip155:31337",
    );
    database.close();
  });

  test("fails closed for missing, corrupt, or disabled registry selection", async () => {
    const missing = new DatabaseSync(":memory:");
    await migratePublicDatabase(sqliteAdapter(missing));
    missing.exec("DELETE FROM wallet_settings");
    await assert.rejects(() => readEvmChainRegistry(sqliteAdapter(missing)));
    missing.close();

    const corrupt = new DatabaseSync(":memory:");
    await migratePublicDatabase(sqliteAdapter(corrupt));
    corrupt.exec(`
      PRAGMA foreign_keys = OFF;
      UPDATE wallet_settings SET selected_chain_id = 'eip155:999999';
      PRAGMA foreign_keys = ON;
    `);
    await assert.rejects(() => readEvmChainRegistry(sqliteAdapter(corrupt)));
    corrupt.close();

    const disabled = new DatabaseSync(":memory:");
    await migratePublicDatabase(sqliteAdapter(disabled));
    disabled.exec("UPDATE chains SET enabled = 0 WHERE id = 'eip155:1'");
    await assert.rejects(() => readEvmChainRegistry(sqliteAdapter(disabled)));
    disabled.close();
  });

  test("does not let callers create arbitrary built-in identities", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    const forged = createEvmChain({
      ...customChain(),
      id: "eip155:999999",
      source: "builtin",
    });

    await assert.rejects(() => saveEvmChainConfig(adapter, forged));
    assert.equal(
      database
        .prepare(
          "SELECT count(*) AS count FROM chains WHERE id = 'eip155:999999'",
        )
        .get()?.count,
      0,
    );
    database.close();
  });

  test("deletes custom chains with their endpoints and signing qualification", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    const chain = customChain();
    const qualification = {
      chainId: chain.id,
      configFingerprint: "0x" + "a".repeat(64),
      profileFingerprint: "0x" + "b".repeat(64),
    };
    await saveEvmChainConfig(adapter, chain, { qualification });
    assert.deepEqual(await readSigningRpcQualifications(adapter), [
      qualification,
    ]);
    await assert.rejects(() => deleteCustomEvmChain(adapter, "eip155:1"));
    await deleteCustomEvmChain(adapter, "eip155:31337");
    assert.deepEqual(await readSigningRpcQualifications(adapter), []);

    assert.equal(
      database
        .prepare(
          "SELECT count(*) AS count FROM chains WHERE id = 'eip155:31337'",
        )
        .get()?.count,
      0,
    );
    assert.equal(
      database
        .prepare(
          "SELECT count(*) AS count FROM rpc_endpoints WHERE chain_id = 'eip155:31337'",
        )
        .get()?.count,
      0,
    );
    database.close();
  });
});
