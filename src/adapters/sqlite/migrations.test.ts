import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, test } from "node:test";

import type { SQLiteDatabase } from "expo-sqlite";
import { keccak256, Transaction, Wallet } from "ethers";

import { computeRpcConfigFingerprint } from "../rpc/router";
import {
  createSecretAccount,
  createWatchOnlyAccount,
} from "../../domain/account";
import { createUnverifiedErc20AssetDefinition } from "../../domain/asset";
import { createCustomErc20MetadataObservation } from "../../domain/customErc20Metadata";
import { DEFAULT_EVM_CHAINS } from "../../domain/chain";
import {
  insertAcceptedCustomErc20Definition,
  MAX_CUSTOM_ERC20_DEFINITIONS,
} from "./customErc20Definitions";
import {
  listEvmChainConfigs,
  readEvmChainRegistry,
  setEvmChainEnabled,
  setSelectedEvmChain,
} from "./chains";
import {
  migratePublicDatabase,
  migratePublicDatabaseThroughV35,
  PUBLIC_DATABASE_SCHEMA_VERSION,
} from "./migrations";

const migrationSigner = new Wallet(
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
);
const migrationUnsigned = Transaction.from({
  type: 2,
  chainId: 1,
  nonce: 1,
  to: "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045",
  value: 1n,
  gasLimit: 21_000n,
  maxFeePerGas: 2_000_000_000n,
  maxPriorityFeePerGas: 1_000_000_000n,
  data: "0x",
  accessList: [],
}).unsignedSerialized;
const migrationSigned = Transaction.from(migrationUnsigned);
migrationSigned.signature = migrationSigner.signingKey.sign(
  migrationSigned.unsignedHash,
);
const migrationRaw = migrationSigned.serialized;

function sqliteAdapter(
  database: DatabaseSync,
  inspectGetAll?: (sql: string) => void,
): SQLiteDatabase {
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
      inspectGetAll?.(sql);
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

function v3Database(): DatabaseSync {
  const database = new DatabaseSync(":memory:");
  database.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE vaults (
      id TEXT PRIMARY KEY NOT NULL,
      kind TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      UNIQUE (id, kind)
    );
    CREATE TABLE accounts (
      id TEXT PRIMARY KEY NOT NULL,
      type TEXT NOT NULL CHECK (type IN ('watch', 'seed', 'private-key')),
      address TEXT NOT NULL COLLATE NOCASE UNIQUE,
      vault_id TEXT,
      derivation_path TEXT,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (vault_id, type) REFERENCES vaults(id, kind) ON DELETE CASCADE,
      CHECK (
        (type = 'watch' AND vault_id IS NULL AND derivation_path IS NULL) OR
        (type = 'seed' AND vault_id IS NOT NULL AND derivation_path IS NOT NULL) OR
        (type = 'private-key' AND vault_id IS NOT NULL AND derivation_path IS NULL)
      )
    );
    CREATE UNIQUE INDEX accounts_seed_vault_path_unique
      ON accounts(vault_id, derivation_path) WHERE type = 'seed';
    CREATE UNIQUE INDEX accounts_private_key_vault_unique
      ON accounts(vault_id) WHERE type = 'private-key';
    PRAGMA user_version = 3;
  `);
  return database;
}

function downgradeTransactionOperationsToV8(database: DatabaseSync): void {
  dropV23LocalQolFixture(database);
  database.exec(`
    DROP TABLE asset_price_observations;
    DROP TABLE asset_balance_observations;
    DROP TABLE account_profiles;
    DROP TABLE account_settings;
    ALTER TABLE transaction_operations RENAME TO transaction_operations_v9;
    CREATE TABLE transaction_operations (
      operation_id TEXT PRIMARY KEY NOT NULL
        CHECK (
          length(operation_id) = 37 AND
          substr(operation_id, 1, 5) = 'txop:' AND
          substr(operation_id, 6) NOT GLOB '*[^0-9a-f]*'
        ),
      chain_id TEXT NOT NULL,
      config_fingerprint TEXT NOT NULL
        CHECK (
          length(config_fingerprint) = 66 AND
          substr(config_fingerprint, 1, 2) = '0x' AND
          substr(config_fingerprint, 3) NOT GLOB '*[^0-9a-f]*'
        ),
      preflight_fingerprint TEXT NOT NULL
        CHECK (
          length(preflight_fingerprint) = 66 AND
          substr(preflight_fingerprint, 1, 2) = '0x' AND
          substr(preflight_fingerprint, 3) NOT GLOB '*[^0-9a-f]*'
        ),
      signer_id TEXT NOT NULL
        CHECK (
          length(signer_id) = 81 AND
          substr(signer_id, 1, 6) = 'local:' AND
          substr(signer_id, 7, 32) NOT GLOB '*[^0-9a-f]*' AND
          substr(signer_id, 39, 3) = ':0x' AND
          substr(signer_id, 42) NOT GLOB '*[^0-9a-f]*'
        ),
      signer_address TEXT NOT NULL CHECK (length(signer_address) = 42),
      unsigned_transaction TEXT NOT NULL CHECK (
        length(unsigned_transaction) >= 6 AND
        length(unsigned_transaction) <= 2050 AND
        length(unsigned_transaction) % 2 = 0 AND
        substr(unsigned_transaction, 1, 4) = '0x02' AND
        substr(unsigned_transaction, 5) NOT GLOB '*[^0-9a-f]*'
      ),
      state TEXT NOT NULL CHECK (
        state IN (
          'reviewing', 'interrupted', 'signed', 'submitting',
          'submission-uncertain', 'submitted'
        )
      ),
      raw_transaction TEXT,
      hash TEXT,
      created_at INTEGER NOT NULL CHECK (created_at > 0),
      updated_at INTEGER NOT NULL CHECK (updated_at >= created_at),
      CHECK (
        (
          state IN ('reviewing', 'interrupted') AND
          raw_transaction IS NULL AND hash IS NULL
        ) OR (
          state IN ('signed', 'submitting', 'submission-uncertain', 'submitted') AND
          raw_transaction IS NOT NULL AND
          length(raw_transaction) >= 6 AND
          length(raw_transaction) <= 2050 AND
          length(raw_transaction) % 2 = 0 AND
          substr(raw_transaction, 1, 4) = '0x02' AND
          substr(raw_transaction, 5) NOT GLOB '*[^0-9a-f]*' AND
          hash IS NOT NULL AND
          length(hash) = 66 AND
          substr(hash, 1, 2) = '0x' AND
          substr(hash, 3) NOT GLOB '*[^0-9a-f]*'
        )
      )
    ) STRICT;
    INSERT INTO transaction_operations (
      operation_id, chain_id, config_fingerprint, preflight_fingerprint,
      signer_id, signer_address, unsigned_transaction, state,
      raw_transaction, hash, created_at, updated_at
    )
    SELECT operation_id, chain_id, config_fingerprint, preflight_fingerprint,
           signer_id, signer_address, unsigned_transaction, state,
           raw_transaction, hash, created_at, updated_at
    FROM transaction_operations_v9;
    DROP TABLE transaction_operations_v9;
    PRAGMA user_version = 8;
  `);
}

function dropV23LocalQolFixture(database: DatabaseSync): void {
  dropV26PhaseOnePersistenceFixture(database);
  database.exec(`
    DROP TABLE activity_archives;
    DROP TABLE recent_recipients;
    DROP TABLE recent_recipient_settings;
    DROP TABLE app_privacy_cover_settings;
  `);
}

function dropV24EarnLockedExitHandoffFixture(database: DatabaseSync): void {
  dropV26PhaseOnePersistenceFixture(database);
  database.exec("DROP TABLE earn_locked_exit_handoffs;");
}

function dropV25ActivityDiscoveryFixture(database: DatabaseSync): void {
  dropV26PhaseOnePersistenceFixture(database);
  database.exec(`DROP TABLE incoming_erc20_activity;
    DROP TABLE incoming_erc20_activity_cursors;
    DROP TABLE wallet_connect_request_events;`);
}

/** Builds a genuine historical fixture after first creating the current DB. */
function dropV26PhaseOnePersistenceFixture(database: DatabaseSync): void {
  if (
    database
      .prepare(
        "SELECT name FROM pragma_table_info('transaction_operations') WHERE name = 'rpc_reference'",
      )
      .get()
  ) {
    database.exec(
      "ALTER TABLE transaction_operations DROP COLUMN rpc_reference",
    );
  }
  database.exec(`
    DROP TABLE IF EXISTS transaction_replacement_attempts;
    DROP TABLE IF EXISTS transaction_replacement_lineages;
    DROP TABLE IF EXISTS sweep_operation_calls;
    DROP TABLE IF EXISTS sweep_operations;
    DROP TABLE IF EXISTS walletconnect_session_permissions;
    DROP TABLE IF EXISTS session_guardrails;
  `);
}

const legacyOutboxColumns = `(
  operation_id, profile, chain_id, config_fingerprint, preflight_fingerprint,
  signer_id, signer_address, unsigned_transaction, state, raw_transaction, hash,
  created_at, updated_at
)`;

describe("public database migrations", () => {
  test("upgrades v31 defaults without deleting retired-chain records or overwriting custom RPCs", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabaseThroughV35(adapter);
    database.exec(`
      DELETE FROM chains WHERE id IN ('eip155:56', 'eip155:4663', 'eip155:43114');
      INSERT INTO chains VALUES
        ('eip155:100', 'Gnosis', 'xDAI', 'xDAI', 18, NULL, 'builtin', 1, 0),
        ('eip155:747474', 'Katana', 'Ether', 'ETH', 18, NULL, 'builtin', 1, 0),
        ('eip155:56', 'My BSC', 'BNB', 'BNB', 18, NULL, 'custom', 0, 0);
      INSERT INTO rpc_endpoints VALUES
        ('eip155:100', 'rpc-1', 0, 'https://gnosis.example/', 1),
        ('eip155:747474', 'rpc-1', 0, 'https://katana.example/', 1),
        ('eip155:56', 'my-rpc', 0, 'https://bsc.example/', 1);
      INSERT INTO asset_price_observations (chain_id, asset_id, kind, entry_phase, retrieved_at)
        VALUES ('eip155:747474', 'eip155:747474/native', 'native', 'missing', 7);
      UPDATE wallet_settings SET selected_chain_id = 'eip155:747474';
      UPDATE chains SET enabled = 0 WHERE id = 'eip155:1';
      UPDATE rpc_endpoints SET url = 'https://base.example/' WHERE chain_id = 'eip155:8453';
      PRAGMA user_version = 31;
    `);

    await migratePublicDatabase(adapter);
    const registry = await readEvmChainRegistry(adapter);
    assert.equal(registry.selected.id, "eip155:1");
    assert.deepEqual(
      registry.chains.map(({ id }) => id).sort(),
      DEFAULT_EVM_CHAINS.map(({ id }) => id).sort(),
    );
    for (const id of ["eip155:100", "eip155:747474"]) {
      const archived = (await listEvmChainConfigs(adapter)).find(
        (chain) => chain.id === id,
      );
      assert.equal(archived?.enabled, false);
      assert.equal(archived?.source, "builtin");
      await assert.rejects(setEvmChainEnabled(adapter, id, true), /retired/);
      await assert.rejects(setSelectedEvmChain(adapter, id), /enabled/);
    }
    assert.equal(
      registry.chains.find(({ id }) => id === "eip155:56")?.source,
      "custom",
    );
    assert.equal(
      registry.chains.find(({ id }) => id === "eip155:56")?.rpcEndpoints[0]
        ?.url,
      "https://bsc.example/",
    );
    assert.equal(
      registry.chains.find(({ id }) => id === "eip155:8453")?.rpcEndpoints[0]
        ?.url,
      "https://base.example/",
    );
    assert.equal(
      database
        .prepare(
          "SELECT retrieved_at FROM asset_price_observations WHERE chain_id = 'eip155:747474'",
        )
        .get()?.retrieved_at,
      7,
    );
    assert.deepEqual(database.prepare("PRAGMA foreign_key_check").all(), []);
    assert.equal(
      database.prepare("PRAGMA user_version").get()?.user_version,
      PUBLIC_DATABASE_SCHEMA_VERSION,
    );

    await migratePublicDatabase(adapter);
    assert.deepEqual(await readEvmChainRegistry(adapter), registry);
    database.close();
  });

  test("updates the v32 built-in Polygon label while keeping edited endpoints and custom metadata", async () => {
    for (const source of ["builtin", "custom"]) {
      const database = new DatabaseSync(":memory:");
      try {
        const adapter = sqliteAdapter(database);
        await migratePublicDatabaseThroughV35(adapter);
        database
          .prepare(
            `
          UPDATE chains
          SET source = ?, native_currency_name = 'Matic', native_currency_symbol = 'MATIC'
          WHERE id = 'eip155:137'
        `,
          )
          .run(source);
        database.exec(`
          UPDATE rpc_endpoints SET url = 'https://polygon.example/' WHERE chain_id = 'eip155:137';
          PRAGMA user_version = 32;
        `);
        await migratePublicDatabase(adapter);
        const polygon = (await readEvmChainRegistry(adapter)).chains.find(
          ({ id }) => id === "eip155:137",
        );
        assert.equal(
          polygon?.nativeCurrency.symbol,
          source === "builtin" ? "POL" : "MATIC",
        );
        assert.equal(polygon?.rpcEndpoints[0]?.url, "https://polygon.example/");
      } finally {
        database.close();
      }
    }
  });

  test("repairs the canonical built-in Base receipt endpoint after v29", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabaseThroughV35(adapter);
    database
      .prepare(
        "UPDATE rpc_endpoints SET url = ? WHERE chain_id = 'eip155:8453' AND position = 0",
      )
      .run("https://base-rpc.publicnode.com/");
    database.exec("PRAGMA user_version = 29;");

    await migratePublicDatabaseThroughV35(adapter);

    assert.equal(
      database
        .prepare(
          "SELECT url FROM rpc_endpoints WHERE chain_id = 'eip155:8453' AND position = 0",
        )
        .get()?.url,
      "https://mainnet.base.org/",
    );

    database
      .prepare(
        "UPDATE rpc_endpoints SET url = ? WHERE chain_id = 'eip155:8453' AND position = 0",
      )
      .run("https://base.example.com");
    database.exec("PRAGMA user_version = 29;");
    await migratePublicDatabase(adapter);
    assert.equal(
      database
        .prepare(
          "SELECT url FROM rpc_endpoints WHERE chain_id = 'eip155:8453' AND position = 0",
        )
        .get()?.url,
      "https://base.example.com",
    );
    database.close();
  });

  test("upgrades v27 with one strict empty public-only activation intent", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabaseThroughV35(adapter);
    database.exec(
      "DROP TABLE pending_account_activation; PRAGMA user_version = 27;",
    );
    await migratePublicDatabase(adapter);
    assert.equal(
      database.prepare("PRAGMA user_version").get()?.user_version,
      PUBLIC_DATABASE_SCHEMA_VERSION,
    );
    assert.equal(
      database
        .prepare("SELECT count(*) AS count FROM pending_account_activation")
        .get()?.count,
      0,
    );
    database.exec(`
      CREATE TRIGGER pending_activation_spoof
      AFTER INSERT ON pending_account_activation BEGIN SELECT 1; END;
    `);
    await assert.rejects(() => migratePublicDatabase(adapter));
    database.close();
  });

  test("upgrades v24 with empty privacy-bounded Activity projection tables", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabaseThroughV35(adapter);
    dropV25ActivityDiscoveryFixture(database);
    database.exec("PRAGMA user_version = 24;");
    await migratePublicDatabase(adapter);
    assert.equal(
      database
        .prepare("SELECT count(*) AS count FROM wallet_connect_request_events")
        .get()?.count,
      0,
    );
    assert.equal(
      database
        .prepare("SELECT count(*) AS count FROM incoming_erc20_activity")
        .get()?.count,
      0,
    );
    database.close();
  });

  test("upgrades v23 with a strict empty receipt-only locked-exit handoff", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabaseThroughV35(adapter);
    dropV24EarnLockedExitHandoffFixture(database);
    database.exec("PRAGMA user_version = 23;");
    await migratePublicDatabase(adapter);
    assert.equal(
      database
        .prepare("SELECT count(*) AS count FROM earn_locked_exit_handoffs")
        .get()?.count,
      0,
    );
    assert.equal(
      database.prepare("PRAGMA user_version").get()?.user_version,
      PUBLIC_DATABASE_SCHEMA_VERSION,
    );
    database.close();
  });

  test("upgrades populated v25 persistence to strict empty Phase-1 tables", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabaseThroughV35(adapter);
    const operationId = `txop:${"f".repeat(32)}`;
    const transactionHash = keccak256(migrationRaw);
    database
      .prepare(
        `INSERT INTO transaction_operations ${legacyOutboxColumns} VALUES (
          ?, 'native-transfer-type2-v1', 'eip155:1', ?, ?, ?, ?, ?,
          'submitted', ?, ?, 1, 2
        )`,
      )
      .run(
        operationId,
        `0x${"1".repeat(64)}`,
        `0x${"2".repeat(64)}`,
        `local:${"a".repeat(32)}:${migrationSigner.address.toLowerCase()}`,
        migrationSigner.address,
        migrationUnsigned,
        migrationRaw,
        transactionHash,
      );
    dropV26PhaseOnePersistenceFixture(database);
    database.exec("PRAGMA user_version = 25;");

    await migratePublicDatabase(adapter);

    assert.equal(
      database.prepare("PRAGMA user_version").get()?.user_version,
      PUBLIC_DATABASE_SCHEMA_VERSION,
    );
    assert.equal(
      database
        .prepare(
          "SELECT hash FROM transaction_operations WHERE operation_id = ?",
        )
        .get(operationId)?.hash,
      transactionHash,
    );
    for (const table of [
      "session_guardrails",
      "walletconnect_session_permissions",
      "sweep_operations",
      "sweep_operation_calls",
      "transaction_replacement_lineages",
      "transaction_replacement_attempts",
    ]) {
      assert.equal(
        database.prepare(`SELECT count(*) AS count FROM ${table}`).get()?.count,
        0,
      );
    }
    database.close();
  });

  test("rebuilds populated v26 Earn rows, outbox links, and receipt handoffs for v27", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabaseThroughV35(adapter);
    const workflowId = `earnwf:${"e".repeat(32)}`;
    const operationId = `txop:${"d".repeat(32)}`;
    const transactionHash = keccak256(migrationRaw);
    const schema = (name: string) =>
      String(
        database
          .prepare(
            "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?",
          )
          .get(name)?.sql,
      );
    const index = (name: string) =>
      String(
        database
          .prepare(
            "SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?",
          )
          .get(name)?.sql,
      );
    const v27WorkflowSql = schema("earn_workflows");
    const stepsSql = schema("earn_workflow_steps");
    const stepsIndexSql = index("earn_workflow_steps_recovery");
    const handoffSql = schema("earn_locked_exit_handoffs");
    const handoffIndexSql = index("earn_locked_exit_handoffs_account");
    const v26WorkflowSql = v27WorkflowSql
      .replace(
        "chain_id TEXT NOT NULL CHECK (chain_id IN ('eip155:1', 'eip155:8453', 'eip155:747474'))",
        "chain_id TEXT NOT NULL CHECK (chain_id = 'eip155:1')",
      )
      .replace(
        "stage TEXT NOT NULL CHECK (stage IN ('single', 'redeem', 'locked-unlock', 'locked-unlock-redeem'))",
        "stage TEXT NOT NULL CHECK (stage IN ('single', 'locked-unlock'))",
      );
    database.exec(`
      DROP TABLE earn_locked_exit_handoffs;
      DROP TABLE earn_workflow_steps;
      DROP TABLE earn_workflows;
      ${v26WorkflowSql};
      ${stepsSql};
      ${stepsIndexSql};
      ${handoffSql};
      ${handoffIndexSql};
    `);
    database
      .prepare(
        `INSERT INTO transaction_operations ${legacyOutboxColumns} VALUES (
          ?, 'earn-workflow-contract-call-type2-v1', 'eip155:1', ?, ?, ?, ?, ?,
          'submitted', ?, ?, 1, 2
        )`,
      )
      .run(
        operationId,
        `0x${"1".repeat(64)}`,
        `0x${"2".repeat(64)}`,
        `local:${"a".repeat(32)}:${migrationSigner.address.toLowerCase()}`,
        migrationSigner.address,
        migrationUnsigned,
        migrationRaw,
        transactionHash,
      );
    database
      .prepare(
        `INSERT INTO earn_workflows VALUES (?, ?, ?, 'eip155:1', 'ethereum-yvusd',
          'unlocked', 'withdraw', 'single', '1', 1, ?, 'active', 1, 2)`,
      )
      .run(
        workflowId,
        `local:${"a".repeat(32)}:${migrationSigner.address.toLowerCase()}`,
        migrationSigner.address,
        `0x${"3".repeat(64)}`,
      );
    database
      .prepare(
        `INSERT INTO earn_workflow_steps VALUES (?, 0, 'action', ?, '0x1', ?, ?,
          'submitted', NULL, NULL, NULL, 1, 2)`,
      )
      .run(
        workflowId,
        `0x${"4".repeat(64)}`,
        `0x${"5".repeat(64)}`,
        operationId,
      );
    database
      .prepare(
        `INSERT INTO earn_locked_exit_handoffs VALUES (?, ?, ?, ?, 'ethereum-yvusd',
          ?, '0x1', ?, NULL, 1, 2)`,
      )
      .run(
        workflowId,
        operationId,
        `local:${"a".repeat(32)}:${migrationSigner.address.toLowerCase()}`,
        migrationSigner.address,
        transactionHash,
        `0x${"6".repeat(64)}`,
      );
    database.exec("PRAGMA user_version = 26;");

    await migratePublicDatabase(adapter);

    assert.equal(
      database.prepare("PRAGMA user_version").get()?.user_version,
      PUBLIC_DATABASE_SCHEMA_VERSION,
    );
    assert.equal(
      database
        .prepare(
          "SELECT chain_id || ':' || stage AS identity FROM earn_workflows",
        )
        .get()?.identity,
      "eip155:1:single",
    );
    assert.equal(
      database.prepare("SELECT operation_id FROM earn_workflow_steps").get()
        ?.operation_id,
      operationId,
    );
    assert.equal(
      database
        .prepare("SELECT parent_operation_id FROM earn_locked_exit_handoffs")
        .get()?.parent_operation_id,
      operationId,
    );
    assert.equal(database.prepare("PRAGMA foreign_key_check").all().length, 0);
    const widened = schema("earn_workflows");
    assert.match(widened, /eip155:8453/u);
    assert.match(widened, /locked-unlock-redeem/u);
    database.close();
  });

  test("rejects pre-existing or corrupt Phase-1 persistence without mutating grants", async () => {
    const historical = new DatabaseSync(":memory:");
    const historicalAdapter = sqliteAdapter(historical);
    await migratePublicDatabase(historicalAdapter);
    dropV26PhaseOnePersistenceFixture(historical);
    historical.exec(`
      CREATE TABLE session_guardrails (substitute TEXT) STRICT;
      PRAGMA user_version = 25;
    `);
    await assert.rejects(() => migratePublicDatabase(historicalAdapter));
    assert.equal(
      historical.prepare("PRAGMA user_version").get()?.user_version,
      25,
    );
    historical.close();

    const current = new DatabaseSync(":memory:");
    const currentAdapter = sqliteAdapter(current);
    await migratePublicDatabase(currentAdapter);
    current.exec(`
      INSERT INTO walletconnect_session_permissions VALUES (
        'wc-session-v1:${"a".repeat(64)}',
        '0x0000000000000000000000000000000000000001',
        1, '["eip155:1"]', '["eth_accounts"]', 1, 0
      );
    `);
    await migratePublicDatabase(currentAdapter);
    assert.equal(
      current
        .prepare(
          "SELECT count(*) AS count FROM walletconnect_session_permissions",
        )
        .get()?.count,
      1,
    );
    current.exec(`
      CREATE TRIGGER phase_one_spoof AFTER INSERT ON session_guardrails
      BEGIN SELECT 1; END;
    `);
    await assert.rejects(() => migratePublicDatabase(currentAdapter));
    current.close();
  });

  test("upgrades every profile-aware v9 through v13 fixture to v19", async () => {
    for (const version of [9, 10, 11, 12, 13]) {
      const database = new DatabaseSync(":memory:");
      const adapter = sqliteAdapter(database);
      await migratePublicDatabaseThroughV35(adapter);
      dropV26PhaseOnePersistenceFixture(database);
      if (version < 10) database.exec("DROP TABLE account_settings");
      if (version < 11) database.exec("DROP TABLE account_profiles");
      if (version < 12) {
        database.exec(
          "DROP TABLE asset_price_observations; DROP TABLE asset_balance_observations",
        );
      }
      if (version < 13) database.exec("DROP TABLE product_state");
      database.exec(`PRAGMA user_version = ${version}`);
      await migratePublicDatabase(adapter);
      assert.equal(
        database.prepare("PRAGMA user_version").get()?.user_version,
        PUBLIC_DATABASE_SCHEMA_VERSION,
      );
      assert.equal(
        database
          .prepare("SELECT count(*) AS count FROM outbound_target_memory")
          .get()?.count,
        0,
      );
    }
  });

  test("fails closed for v15 target-memory trigger and capacity corruption", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    database.exec(`
      CREATE TRIGGER target_memory_noop AFTER INSERT ON outbound_target_memory
      BEGIN SELECT 1; END;
    `);
    await assert.rejects(() => migratePublicDatabase(adapter));
    database.exec("DROP TRIGGER target_memory_noop");
    const account = `local:${"1".repeat(32)}:0x000000000000000000000000000000000000dead`;
    database.exec(`
      INSERT INTO vaults VALUES ('${"1".repeat(32)}', 'private-key', 1, NULL);
      INSERT INTO accounts VALUES ('${account}', 'private-key', '0x000000000000000000000000000000000000dEaD', '${"1".repeat(32)}', NULL, 1);
      WITH RECURSIVE rows(value) AS (
        VALUES(1) UNION ALL SELECT value + 1 FROM rows WHERE value < 1001
      )
      INSERT INTO outbound_target_memory
        (account_id, chain_id, profile, target_hash, first_submitted_at, last_submitted_at)
      SELECT '${account}', 'eip155:1', 'native-transfer-type2-v1',
             '0x' || lower(hex(randomblob(32))), 1, 1 FROM rows;
    `);
    await assert.rejects(() => migratePublicDatabase(adapter));
  });

  test("creates current public persistence", async () => {
    const database = new DatabaseSync(":memory:");
    await migratePublicDatabase(sqliteAdapter(database));

    assert.equal(
      database.prepare("PRAGMA user_version").get()?.user_version,
      PUBLIC_DATABASE_SCHEMA_VERSION,
    );
    assert.equal(
      database
        .prepare(
          "SELECT selected_chain_id FROM wallet_settings WHERE singleton = 1",
        )
        .get()?.selected_chain_id,
      "eip155:1",
    );
    assert.equal(
      database.prepare("SELECT count(*) AS count FROM chains").get()?.count,
      DEFAULT_EVM_CHAINS.length,
    );
    assert.equal(
      database.prepare("SELECT count(*) AS count FROM rpc_endpoints").get()
        ?.count,
      DEFAULT_EVM_CHAINS.reduce(
        (count, chain) => count + chain.rpcEndpoints.length,
        0,
      ),
    );
    const privacy = database
      .prepare("SELECT singleton, preference FROM balance_privacy_settings")
      .get();
    assert.equal(privacy?.singleton, 1);
    assert.equal(privacy?.preference, "visible");
    const notifications = database
      .prepare(
        "SELECT singleton, preference, enabled_at FROM transaction_notification_preferences",
      )
      .get();
    assert.equal(notifications?.singleton, 1);
    assert.equal(notifications?.preference, "off");
    assert.equal(notifications?.enabled_at, null);
    assert.equal(
      database
        .prepare(
          "SELECT count(*) AS count FROM transaction_notification_reservations",
        )
        .get()?.count,
      0,
    );
    const accountSettings = database
      .prepare("SELECT singleton, selected_account_id FROM account_settings")
      .get();
    assert.equal(accountSettings?.singleton, 1);
    assert.equal(accountSettings?.selected_account_id, null);
    assert.match(
      String(
        database
          .prepare(
            "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'account_settings'",
          )
          .get()?.sql,
      ),
      /STRICT$/,
    );
    assert.throws(() =>
      database.exec(
        "INSERT INTO rpc_endpoints VALUES ('eip155:1', 'duplicate', 0, 'https://duplicate.example', 1)",
      ),
    );
    assert.match(
      String(
        database
          .prepare(
            "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'contacts'",
          )
          .get()?.sql,
      ),
      /STRICT$/,
    );
    assert.throws(() =>
      database.exec(
        "INSERT INTO contacts VALUES ('bad', 'Alice', '0x0000000000000000000000000000000000000001', NULL, 1, 1)",
      ),
    );
    assert.throws(() =>
      database.exec(
        "INSERT INTO vaults (id, kind, created_at, deletion_requested_at) VALUES ('0123456789abcdef0123456789abcdef', 'seed', 1, 0)",
      ),
    );
    assert.deepEqual(
      {
        ...database
          .prepare(
            "SELECT singleton, onboarding_state, onboarding_completed_at FROM product_state",
          )
          .get(),
      },
      {
        singleton: 1,
        onboarding_state: "fresh",
        onboarding_completed_at: null,
      },
    );
    database.close();
  });

  test("upgrades a populated genuine v19 outbox with notification reservations before wallet tables existed", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabaseThroughV35(adapter);
    const operationId = `txop:${"9".repeat(32)}`;
    const transactionHash = keccak256(migrationRaw);
    database
      .prepare(
        `INSERT INTO transaction_operations ${legacyOutboxColumns} VALUES (?, 'native-transfer-type2-v1', 'eip155:1', ?, ?, ?, ?, ?, 'submitted', ?, ?, 1, 2)`,
      )
      .run(
        operationId,
        `0x${"1".repeat(64)}`,
        `0x${"2".repeat(64)}`,
        `local:${"a".repeat(32)}:${migrationSigner.address.toLowerCase()}`,
        migrationSigner.address,
        migrationUnsigned,
        migrationRaw,
        transactionHash,
      );
    database
      .prepare(
        "INSERT INTO transaction_notification_reservations VALUES (?, ?, 'confirmed', 2)",
      )
      .run(operationId, transactionHash);
    dropV23LocalQolFixture(database);
    const transactionSql = database
      .prepare(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'transaction_operations'",
      )
      .get()?.sql as string;
    const reservationSql = database
      .prepare(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'transaction_notification_reservations'",
      )
      .get()?.sql as string;
    database.exec(
      "DROP TABLE transaction_notification_reservations; ALTER TABLE transaction_operations RENAME TO transaction_operations_v19_fixture;",
    );
    database.exec(
      transactionSql.replace(
        "        'earn-workflow-contract-call-type2-v1',\n",
        "",
      ),
    );
    database.exec(
      "INSERT INTO transaction_operations SELECT * FROM transaction_operations_v19_fixture; DROP TABLE transaction_operations_v19_fixture;",
    );
    database.exec(
      `${reservationSql}; DROP TABLE earn_workflow_steps; DROP TABLE earn_workflows; DROP TABLE wallet_call_receipt_log_topics; DROP TABLE wallet_call_receipt_logs; DROP TABLE wallet_call_receipts; DROP TABLE wallet_call_bundle_operations; DROP TABLE wallet_call_bundles; PRAGMA user_version = 19;`,
    );
    database
      .prepare(
        "INSERT INTO transaction_notification_reservations VALUES (?, ?, 'confirmed', 2)",
      )
      .run(operationId, transactionHash);
    await migratePublicDatabase(adapter);
    assert.equal(
      database
        .prepare(
          "SELECT operation_id FROM transaction_notification_reservations",
        )
        .get()?.operation_id,
      operationId,
    );
    assert.equal(
      database
        .prepare("SELECT count(*) AS count FROM wallet_call_bundle_operations")
        .get()?.count,
      0,
    );
    database.close();
  });

  test("creates and fails closed on the bounded v21 wallet-call persistence", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    assert.equal(
      database.prepare("PRAGMA user_version").get()?.user_version,
      PUBLIC_DATABASE_SCHEMA_VERSION,
    );
    assert.equal(
      database
        .prepare("SELECT count(*) AS count FROM wallet_call_bundles")
        .get()?.count,
      0,
    );
    database.exec("PRAGMA ignore_check_constraints = ON");
    database.exec(
      "INSERT INTO wallet_call_bundles VALUES ('a', 'bad', 'bad', 'bad', 1, 5, 100, 0, 0, 86400)",
    );
    database.exec("PRAGMA ignore_check_constraints = OFF");
    await assert.rejects(() => migratePublicDatabase(adapter));
  });

  test("upgrades empty v20 wallet-call state with strict ordered log storage and sender/app id uniqueness", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabaseThroughV35(adapter);
    dropV26PhaseOnePersistenceFixture(database);
    database.exec(`
      DROP TABLE wallet_call_receipt_log_topics;
      DROP TABLE wallet_call_receipt_logs;
      DROP INDEX wallet_call_bundle_sender_app_id_unique;
      PRAGMA user_version = 20;
    `);
    await migratePublicDatabase(adapter);
    assert.equal(
      database.prepare("PRAGMA user_version").get()?.user_version,
      PUBLIC_DATABASE_SCHEMA_VERSION,
    );
    assert.equal(
      database
        .prepare(
          "SELECT count(*) AS count FROM pragma_table_info('wallet_call_receipt_logs')",
        )
        .get()?.count,
      8,
    );
    assert.equal(
      database
        .prepare(
          "SELECT count(*) AS count FROM pragma_table_info('wallet_call_receipt_log_topics')",
        )
        .get()?.count,
      8,
    );

    database.exec(`
      INSERT INTO wallet_call_bundles VALUES (
        '${"a".repeat(64)}', '${migrationSigner.address}', 'eip155:1',
        'same-id', 100, 1, 100, 1, 1, 86401
      );
    `);
    assert.throws(() =>
      database.exec(`
        INSERT INTO wallet_call_bundles VALUES (
          '${"a".repeat(64)}', '${migrationSigner.address}', 'eip155:11155111',
          'same-id', 100, 1, 100, 1, 1, 86401
        );
      `),
    );
    database.close();

    const terminal = new DatabaseSync(":memory:");
    const terminalAdapter = sqliteAdapter(terminal);
    await migratePublicDatabaseThroughV35(terminalAdapter);
    dropV26PhaseOnePersistenceFixture(terminal);
    terminal.exec(`
      INSERT INTO wallet_call_bundles VALUES (
        '${"a".repeat(64)}', '${migrationSigner.address}', 'eip155:1',
        'terminal', 100, 1, 200, 1, 2, 86401
      );
      INSERT INTO wallet_call_receipts VALUES (
        '${"a".repeat(64)}', '${migrationSigner.address}', 'eip155:1',
        'terminal', 0, '0x1', '0x${"1".repeat(64)}', '0x1', '0x5208',
        '0x${"2".repeat(64)}'
      );
      DROP TABLE wallet_call_receipt_log_topics;
      DROP TABLE wallet_call_receipt_logs;
      DROP INDEX wallet_call_bundle_sender_app_id_unique;
      PRAGMA user_version = 20;
    `);
    await assert.rejects(
      () => migratePublicDatabase(terminalAdapter),
      /cannot be upgraded without required logs/,
    );
    terminal.close();
  });

  test("preserves populated v21 wallet-call associations while widening the outbox profile CHECK", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabaseThroughV35(adapter);
    const operationId = `txop:${"a".repeat(32)}`;
    const hash = keccak256(migrationRaw);
    database
      .prepare(
        `INSERT INTO transaction_operations ${legacyOutboxColumns} VALUES (?, 'native-transfer-type2-v1', 'eip155:1', ?, ?, ?, ?, ?, 'submitted', ?, ?, 1, 2)`,
      )
      .run(
        operationId,
        `0x${"1".repeat(64)}`,
        `0x${"2".repeat(64)}`,
        `local:${"a".repeat(32)}:${migrationSigner.address.toLowerCase()}`,
        migrationSigner.address,
        migrationUnsigned,
        migrationRaw,
        hash,
      );
    database
      .prepare(
        `INSERT INTO wallet_call_bundles VALUES (?, ?, 'eip155:1', 'bundle', 100, 1, 200, 1, 1, 86401)`,
      )
      .run("b".repeat(64), migrationSigner.address);
    database
      .prepare(
        `INSERT INTO wallet_call_bundle_operations VALUES (?, ?, 'eip155:1', 'bundle', 0, ?)`,
      )
      .run("b".repeat(64), migrationSigner.address, operationId);
    database
      .prepare(
        `INSERT INTO wallet_call_receipts VALUES (?, ?, 'eip155:1', 'bundle', 0, '0x1', ?, '0x1', '0x1', ?)`,
      )
      .run(
        "b".repeat(64),
        migrationSigner.address,
        `0x${"c".repeat(64)}`,
        hash,
      );
    database
      .prepare(
        `INSERT INTO wallet_call_receipt_logs VALUES (?, ?, 'eip155:1', 'bundle', 0, 0, ?, '0x')`,
      )
      .run(
        "b".repeat(64),
        migrationSigner.address,
        migrationSigner.address.toLowerCase(),
      );
    database
      .prepare(
        `INSERT INTO wallet_call_receipt_log_topics VALUES (?, ?, 'eip155:1', 'bundle', 0, 0, 0, ?)`,
      )
      .run("b".repeat(64), migrationSigner.address, `0x${"d".repeat(64)}`);
    database
      .prepare(
        `INSERT INTO transaction_notification_reservations VALUES (?, ?, 'confirmed', 2)`,
      )
      .run(operationId, hash);
    dropV23LocalQolFixture(database);
    const transactionSql = database
      .prepare(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'transaction_operations'",
      )
      .get()?.sql as string;
    const associationSql = database
      .prepare(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'wallet_call_bundle_operations'",
      )
      .get()?.sql as string;
    const reservationSql = database
      .prepare(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'transaction_notification_reservations'",
      )
      .get()?.sql as string;
    database.exec(
      "DROP TABLE wallet_call_bundle_operations; DROP TABLE transaction_notification_reservations; ALTER TABLE transaction_operations RENAME TO transaction_operations_v21_fixture;",
    );
    database.exec(
      transactionSql.replace(
        "        'earn-workflow-contract-call-type2-v1',\n",
        "",
      ),
    );
    database.exec(
      "INSERT INTO transaction_operations SELECT * FROM transaction_operations_v21_fixture; DROP TABLE transaction_operations_v21_fixture;",
    );
    database.exec(`${associationSql}; ${reservationSql};`);
    database
      .prepare(
        `INSERT INTO wallet_call_bundle_operations VALUES (?, ?, 'eip155:1', 'bundle', 0, ?)`,
      )
      .run("b".repeat(64), migrationSigner.address, operationId);
    database
      .prepare(
        `INSERT INTO transaction_notification_reservations VALUES (?, ?, 'confirmed', 2)`,
      )
      .run(operationId, hash);
    database.exec(
      "DROP TABLE earn_workflow_steps; DROP TABLE earn_workflows; PRAGMA user_version = 21",
    );
    await migratePublicDatabase(adapter);
    assert.equal(
      database
        .prepare("SELECT operation_id FROM wallet_call_bundle_operations")
        .get()?.operation_id,
      operationId,
    );
    assert.equal(
      database
        .prepare("SELECT count(*) AS count FROM wallet_call_receipts")
        .get()?.count,
      1,
    );
    assert.equal(
      database
        .prepare("SELECT count(*) AS count FROM wallet_call_receipt_logs")
        .get()?.count,
      1,
    );
    assert.equal(
      database
        .prepare("SELECT count(*) AS count FROM wallet_call_receipt_log_topics")
        .get()?.count,
      1,
    );
    assert.equal(
      database
        .prepare(
          "SELECT count(*) AS count FROM transaction_notification_reservations",
        )
        .get()?.count,
      1,
    );
    database.close();
  });

  test("fails closed before v21 outbox rebuild when dependent or outbox triggers are present", async () => {
    for (const target of [
      "transaction_operations",
      "wallet_call_bundle_operations",
      "transaction_notification_reservations",
    ]) {
      const database = new DatabaseSync(":memory:");
      const adapter = sqliteAdapter(database);
      await migratePublicDatabaseThroughV35(adapter);
      database.exec(
        `CREATE TRIGGER v21_rebuild_spoof AFTER INSERT ON ${target} BEGIN SELECT 1; END; PRAGMA user_version = 21;`,
      );
      await assert.rejects(() => migratePublicDatabase(adapter));
      database.close();
    }
  });

  test("fails closed when current receipt-log schema is replaced or malformed", async () => {
    const schema = new DatabaseSync(":memory:");
    const schemaAdapter = sqliteAdapter(schema);
    await migratePublicDatabase(schemaAdapter);
    schema.exec(`
      DROP TABLE wallet_call_receipt_log_topics;
      CREATE TABLE wallet_call_receipt_log_topics (topic TEXT) STRICT;
    `);
    await assert.rejects(() => migratePublicDatabase(schemaAdapter));
    schema.close();

    const row = new DatabaseSync(":memory:");
    const rowAdapter = sqliteAdapter(row);
    await migratePublicDatabase(rowAdapter);
    row.exec(`
      INSERT INTO wallet_call_bundles VALUES (
        '${"a".repeat(64)}', '${migrationSigner.address}', 'eip155:1',
        'bundle', 100, 1, 200, 1, 2, 86401
      );
      INSERT INTO wallet_call_receipts VALUES (
        '${"a".repeat(64)}', '${migrationSigner.address}', 'eip155:1',
        'bundle', 0, '0x1', '0x${"1".repeat(64)}', '0x1', '0x5208',
        '0x${"2".repeat(64)}'
      );
      PRAGMA ignore_check_constraints = ON;
      INSERT INTO wallet_call_receipt_logs VALUES (
        '${"a".repeat(64)}', '${migrationSigner.address}', 'eip155:1',
        'bundle', 0, 0, '0x000000000000000000000000000000000000dEaD', '0x'
      );
      PRAGMA ignore_check_constraints = OFF;
    `);
    await assert.rejects(() => migratePublicDatabase(rowAdapter));
    row.close();
  });

  test("fails closed for current notification preference corruption", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    database.exec(`
      CREATE TRIGGER notification_preference_noop
      AFTER UPDATE ON transaction_notification_preferences
      BEGIN SELECT 1; END;
    `);
    await assert.rejects(() => migratePublicDatabase(adapter));
    database.exec("DROP TRIGGER notification_preference_noop");
    database.exec("PRAGMA ignore_check_constraints = ON");
    database.exec(`
      UPDATE transaction_notification_preferences
      SET preference = 'on', enabled_at = NULL WHERE singleton = 1;
    `);
    database.exec("PRAGMA ignore_check_constraints = OFF");
    await assert.rejects(() => migratePublicDatabase(adapter));
    database.close();
  });

  test("upgrades populated v22 notification reservations and creates strict local QoL persistence", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabaseThroughV35(adapter);
    const operationId = `txop:${"7".repeat(32)}`;
    const hash = keccak256(migrationRaw);
    database
      .prepare(
        `INSERT INTO transaction_operations ${legacyOutboxColumns} VALUES (
          ?, 'native-transfer-type2-v1', 'eip155:1', ?, ?, ?, ?, ?,
          'submitted', ?, ?, 1, 2
        )`,
      )
      .run(
        operationId,
        `0x${"1".repeat(64)}`,
        `0x${"2".repeat(64)}`,
        `local:${"a".repeat(32)}:${migrationSigner.address.toLowerCase()}`,
        migrationSigner.address,
        migrationUnsigned,
        migrationRaw,
        hash,
      );
    const currentReservationSql = String(
      database
        .prepare(
          "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'transaction_notification_reservations'",
        )
        .get()?.sql,
    );
    database.exec("DROP TABLE transaction_notification_reservations;");
    database.exec(
      currentReservationSql.replace(
        "terminal_status IN ('confirmed', 'failed', 'reorged', 'long-pending', 'monitoring-stopped')",
        "terminal_status IN ('confirmed', 'failed')",
      ),
    );
    database
      .prepare(
        "INSERT INTO transaction_notification_reservations VALUES (?, ?, 'confirmed', 2)",
      )
      .run(operationId, hash);
    dropV23LocalQolFixture(database);
    database.exec("PRAGMA user_version = 22;");

    await migratePublicDatabase(adapter);
    assert.equal(
      database.prepare("PRAGMA user_version").get()?.user_version,
      PUBLIC_DATABASE_SCHEMA_VERSION,
    );
    assert.deepEqual(
      {
        ...database
          .prepare(
            "SELECT terminal_status, reserved_at FROM transaction_notification_reservations",
          )
          .get(),
      },
      { terminal_status: "confirmed", reserved_at: 2 },
    );
    database
      .prepare(
        "INSERT INTO transaction_notification_reservations VALUES (?, ?, 'reorged', 3)",
      )
      .run(operationId, hash);
    assert.deepEqual(
      {
        ...database
          .prepare(
            "SELECT singleton, enabled, enabled_at FROM recent_recipient_settings",
          )
          .get(),
      },
      { singleton: 1, enabled: 0, enabled_at: null },
    );
    assert.deepEqual(
      {
        ...database
          .prepare(
            "SELECT singleton, preference FROM app_privacy_cover_settings",
          )
          .get(),
      },
      { singleton: 1, preference: "off" },
    );
    database.exec(
      "CREATE TRIGGER activity_archive_spoof AFTER INSERT ON activity_archives BEGIN SELECT 1; END;",
    );
    await assert.rejects(migratePublicDatabase(adapter));
    database.close();
  });

  test("upgrades v15 privacy persistence and fails closed for its schema or row corruption", async () => {
    const upgrade = new DatabaseSync(":memory:");
    const upgradeAdapter = sqliteAdapter(upgrade);
    await migratePublicDatabaseThroughV35(upgradeAdapter);
    dropV26PhaseOnePersistenceFixture(upgrade);
    upgrade.exec(`
      DROP TABLE hidden_balance_assets;
      DROP TABLE balance_privacy_settings;
      PRAGMA user_version = 15;
    `);
    await migratePublicDatabase(upgradeAdapter);
    const privacy = upgrade
      .prepare("SELECT singleton, preference FROM balance_privacy_settings")
      .get();
    assert.equal(privacy?.singleton, 1);
    assert.equal(privacy?.preference, "visible");
    upgrade.close();

    const schema = new DatabaseSync(":memory:");
    const schemaAdapter = sqliteAdapter(schema);
    await migratePublicDatabase(schemaAdapter);
    schema.exec(`
      DROP TABLE hidden_balance_assets;
      CREATE TABLE hidden_balance_assets (
        account_id TEXT NOT NULL,
        chain_id TEXT NOT NULL,
        asset_id TEXT NOT NULL,
        PRIMARY KEY (account_id, chain_id, asset_id)
      ) STRICT;
    `);
    await assert.rejects(() => migratePublicDatabase(schemaAdapter));
    assert.equal(
      schema.prepare("PRAGMA user_version").get()?.user_version,
      PUBLIC_DATABASE_SCHEMA_VERSION,
    );
    schema.close();

    const temporary = new DatabaseSync(":memory:");
    const temporaryAdapter = sqliteAdapter(temporary);
    await migratePublicDatabase(temporaryAdapter);
    temporary.exec(
      "CREATE TEMP TABLE balance_privacy_settings (singleton INTEGER, preference TEXT);",
    );
    await assert.rejects(() => migratePublicDatabase(temporaryAdapter));
    assert.equal(
      temporary.prepare("PRAGMA user_version").get()?.user_version,
      PUBLIC_DATABASE_SCHEMA_VERSION,
    );
    temporary.close();

    const row = new DatabaseSync(":memory:");
    const rowAdapter = sqliteAdapter(row);
    await migratePublicDatabase(rowAdapter);
    row.exec(`
      PRAGMA ignore_check_constraints = ON;
      UPDATE balance_privacy_settings SET preference = 'unknown';
      PRAGMA ignore_check_constraints = OFF;
    `);
    await assert.rejects(() => migratePublicDatabase(rowAdapter));
    assert.equal(
      row.prepare("PRAGMA user_version").get()?.user_version,
      PUBLIC_DATABASE_SCHEMA_VERSION,
    );
    row.close();
  });

  test("fails closed for current product-state schema and row corruption", async () => {
    const schema = new DatabaseSync(":memory:");
    const schemaAdapter = sqliteAdapter(schema);
    await migratePublicDatabase(schemaAdapter);
    schema.exec(`
      DROP TABLE product_state;
      CREATE TABLE product_state (
        singleton INTEGER PRIMARY KEY NOT NULL,
        onboarding_state TEXT NOT NULL,
        onboarding_completed_at INTEGER
      ) STRICT;
      INSERT INTO product_state VALUES (1, 'fresh', NULL);
    `);
    await assert.rejects(() => migratePublicDatabase(schemaAdapter));
    assert.equal(
      schema.prepare("PRAGMA user_version").get()?.user_version,
      PUBLIC_DATABASE_SCHEMA_VERSION,
    );
    schema.close();

    const row = new DatabaseSync(":memory:");
    const rowAdapter = sqliteAdapter(row);
    await migratePublicDatabase(rowAdapter);
    row.exec(`
      PRAGMA ignore_check_constraints = ON;
      UPDATE product_state
      SET onboarding_state = 'complete', onboarding_completed_at = NULL;
      PRAGMA ignore_check_constraints = OFF;
    `);
    await assert.rejects(() => migratePublicDatabase(rowAdapter));
    assert.equal(
      row.prepare("PRAGMA user_version").get()?.user_version,
      PUBLIC_DATABASE_SCHEMA_VERSION,
    );
    row.close();
  });

  test("upgrades a real v3 database idempotently", async () => {
    const database = v3Database();
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    await migratePublicDatabase(adapter);

    assert.equal(
      database.prepare("PRAGMA user_version").get()?.user_version,
      PUBLIC_DATABASE_SCHEMA_VERSION,
    );
    assert.equal(
      database.prepare("SELECT count(*) AS count FROM chains").get()?.count,
      DEFAULT_EVM_CHAINS.length,
    );
    assert.equal(
      database.prepare("SELECT count(*) AS count FROM wallet_settings").get()
        ?.count,
      1,
    );
    assert.equal(
      database.prepare("SELECT onboarding_state FROM product_state").get()
        ?.onboarding_state,
      "complete",
    );
    database.close();
  });

  test("treats intact v12 databases as returning with or without accounts", async () => {
    for (const withAccount of [false, true]) {
      const database = new DatabaseSync(":memory:");
      const adapter = sqliteAdapter(database);
      await migratePublicDatabaseThroughV35(adapter);
      dropV26PhaseOnePersistenceFixture(database);
      const account = createWatchOnlyAccount(
        "0x0000000000000000000000000000000000000008",
      );
      database
        .prepare(
          "INSERT INTO accounts (id, type, address, created_at) VALUES (?, 'watch', ?, 1)",
        )
        .run(account.id, account.address);
      database
        .prepare("UPDATE account_settings SET selected_account_id = ?")
        .run(account.id);
      if (!withAccount) {
        database.exec(
          "UPDATE account_settings SET selected_account_id = NULL; DELETE FROM accounts;",
        );
      }
      database.exec("DROP TABLE product_state; PRAGMA user_version = 12;");

      await migratePublicDatabase(adapter);
      const state = database
        .prepare(
          "SELECT onboarding_state, onboarding_completed_at FROM product_state",
        )
        .get();
      assert.equal(state?.onboarding_state, "complete");
      const completedAt = state?.onboarding_completed_at;
      assert.ok(
        typeof completedAt === "number" &&
          Number.isSafeInteger(completedAt) &&
          completedAt > 0,
      );
      database.close();
    }
  });

  test("upgrades a real v4 database with contacts idempotently", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    database.exec("DROP TABLE onchain_activity");
    dropV26PhaseOnePersistenceFixture(database);
    database.exec(
      "DROP TABLE asset_price_observations; DROP TABLE asset_balance_observations; DROP TABLE account_profiles; DROP TABLE account_settings; DROP TABLE custom_erc20_definitions; DROP TABLE transaction_operations; DROP TABLE contacts; ALTER TABLE vaults DROP COLUMN deletion_requested_at; PRAGMA user_version = 4;",
    );

    await migratePublicDatabase(adapter);
    await migratePublicDatabase(adapter);

    assert.equal(
      database.prepare("PRAGMA user_version").get()?.user_version,
      PUBLIC_DATABASE_SCHEMA_VERSION,
    );
    assert.equal(
      database.prepare("SELECT count(*) AS count FROM contacts").get()?.count,
      0,
    );
    database.close();
  });

  test("upgrades v17 contacts as unchecked and rejects a forged attestation", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabaseThroughV35(adapter);
    dropV26PhaseOnePersistenceFixture(database);
    database.exec(`
      INSERT INTO contacts (
        id, label, address, note, created_at, updated_at,
        checked_outside_wren_at
      ) VALUES (
        'contact:00000000000000000000000000000001',
        'Alice',
        '0x0000000000000000000000000000000000000001',
        NULL,
        1,
        1,
        NULL
      );
      ALTER TABLE contacts DROP COLUMN checked_outside_wren_at;
      PRAGMA user_version = 17;
    `);

    await migratePublicDatabase(adapter);
    await migratePublicDatabase(adapter);
    assert.equal(
      database.prepare("PRAGMA user_version").get()?.user_version,
      PUBLIC_DATABASE_SCHEMA_VERSION,
    );
    assert.equal(
      database.prepare("SELECT checked_outside_wren_at FROM contacts").get()
        ?.checked_outside_wren_at,
      null,
    );

    dropV26PhaseOnePersistenceFixture(database);
    database.exec(`
      UPDATE contacts SET checked_outside_wren_at = 1;
      PRAGMA user_version = 17;
    `);
    await assert.rejects(() => migratePublicDatabase(adapter));
    assert.equal(
      database.prepare("PRAGMA user_version").get()?.user_version,
      17,
    );
    database.close();
  });

  test("upgrades v5 vaults with a nullable deletion intent idempotently", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    database.exec("DROP TABLE onchain_activity");
    dropV26PhaseOnePersistenceFixture(database);
    database.exec(
      `DROP TABLE asset_price_observations;
       DROP TABLE asset_balance_observations;
       DROP TABLE account_profiles;
       DROP TABLE account_settings;
       DROP TABLE custom_erc20_definitions;
       INSERT INTO vaults (id, kind, created_at)
         VALUES ('0123456789abcdef0123456789abcdef', 'seed', 1);
       DROP TABLE transaction_operations;
       ALTER TABLE vaults DROP COLUMN deletion_requested_at;
       PRAGMA user_version = 5;`,
    );

    await migratePublicDatabase(adapter);
    await migratePublicDatabase(adapter);
    assert.equal(
      database.prepare("PRAGMA user_version").get()?.user_version,
      PUBLIC_DATABASE_SCHEMA_VERSION,
    );
    assert.equal(
      database.prepare("SELECT deletion_requested_at FROM vaults LIMIT 1").get()
        ?.deletion_requested_at,
      null,
    );
    database.close();
  });

  test("upgrades a real v6 database with the strict transaction outbox idempotently", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    database.exec("DROP TABLE onchain_activity");
    dropV26PhaseOnePersistenceFixture(database);
    database.exec(
      "DROP TABLE asset_price_observations; DROP TABLE asset_balance_observations; DROP TABLE account_profiles; DROP TABLE account_settings; DROP TABLE custom_erc20_definitions; DROP TABLE transaction_operations; PRAGMA user_version = 6;",
    );

    await migratePublicDatabase(adapter);
    await migratePublicDatabase(adapter);

    assert.equal(
      database.prepare("PRAGMA user_version").get()?.user_version,
      PUBLIC_DATABASE_SCHEMA_VERSION,
    );
    assert.match(
      String(
        database
          .prepare(
            "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'transaction_operations'",
          )
          .get()?.sql,
      ),
      /STRICT$/,
    );
    database.close();
  });

  test("upgrades a real v7 database with strict custom ERC-20 storage idempotently", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    database.exec("DROP TABLE onchain_activity");
    dropV26PhaseOnePersistenceFixture(database);
    downgradeTransactionOperationsToV8(database);
    database.exec(
      "DROP TABLE custom_erc20_definitions; PRAGMA user_version = 7;",
    );

    await migratePublicDatabase(adapter);
    await migratePublicDatabase(adapter);
    assert.equal(
      database.prepare("PRAGMA user_version").get()?.user_version,
      PUBLIC_DATABASE_SCHEMA_VERSION,
    );
    assert.match(
      String(
        database
          .prepare(
            "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'custom_erc20_definitions'",
          )
          .get()?.sql,
      ),
      /STRICT$/,
    );
    database.close();
  });

  test("upgrades a populated v8 outbox and backfills the native-transfer profile", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    database.exec("DROP TABLE onchain_activity");
    dropV26PhaseOnePersistenceFixture(database);
    database
      .prepare(
        `INSERT INTO transaction_operations (
           operation_id, profile, chain_id, config_fingerprint,
           preflight_fingerprint, signer_id, signer_address,
           unsigned_transaction, state, raw_transaction, hash,
           created_at, updated_at
         ) VALUES (?, 'native-transfer-type2-v1', 'eip155:1', ?, ?, ?, ?, ?,
                   'signed', ?, ?, 1, 2)`,
      )
      .run(
        `txop:${"01".repeat(16)}`,
        `0x${"11".repeat(32)}`,
        `0x${"22".repeat(32)}`,
        `local:${"ab".repeat(16)}:${migrationSigner.address.toLowerCase()}`,
        migrationSigner.address,
        migrationUnsigned,
        migrationRaw,
        keccak256(migrationRaw),
      );
    downgradeTransactionOperationsToV8(database);

    await migratePublicDatabase(adapter);
    await migratePublicDatabase(adapter);

    assert.equal(
      database.prepare("PRAGMA user_version").get()?.user_version,
      PUBLIC_DATABASE_SCHEMA_VERSION,
    );
    const migrated = database
      .prepare(
        "SELECT profile, state FROM transaction_operations WHERE operation_id = ?",
      )
      .get(`txop:${"01".repeat(16)}`);
    assert.equal(migrated?.profile, "native-transfer-type2-v1");
    assert.equal(migrated?.state, "signed");
    assert.equal(
      database
        .prepare(
          "SELECT count(*) AS count FROM sqlite_master WHERE name = 'transaction_operations_v8'",
        )
        .get()?.count,
      0,
    );
    database.close();
  });

  test("upgrades v9 with deterministic watch-first live-account selection", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabaseThroughV35(adapter);
    dropV26PhaseOnePersistenceFixture(database);
    database.exec(
      "DROP TABLE asset_price_observations; DROP TABLE asset_balance_observations; DROP TABLE account_profiles; DROP TABLE account_settings",
    );

    const earlierSecret = createSecretAccount({
      type: "seed",
      address: "0x0000000000000000000000000000000000000001",
      vaultId: "11111111111111111111111111111111",
      derivationPath: "m/44'/60'/0'/0/0",
    });
    const earlierWatch = createWatchOnlyAccount(
      "0x0000000000000000000000000000000000000002",
    );
    const laterWatch = createWatchOnlyAccount(
      "0x0000000000000000000000000000000000000003",
    );
    database
      .prepare(
        "INSERT INTO vaults (id, kind, created_at) VALUES (?, 'seed', 1)",
      )
      .run(earlierSecret.vaultId);
    database
      .prepare(
        `INSERT INTO accounts
           (id, type, address, vault_id, derivation_path, created_at)
         VALUES (?, 'seed', ?, ?, ?, 1)`,
      )
      .run(
        earlierSecret.id,
        earlierSecret.address,
        earlierSecret.vaultId,
        earlierSecret.derivationPath,
      );
    for (const [account, createdAt] of [
      [laterWatch, 30],
      [earlierWatch, 20],
    ] as const) {
      database
        .prepare(
          `INSERT INTO accounts (id, type, address, created_at)
           VALUES (?, 'watch', ?, ?)`,
        )
        .run(account.id, account.address, createdAt);
    }
    database.exec("PRAGMA user_version = 9");

    await migratePublicDatabase(adapter);
    await migratePublicDatabase(adapter);

    assert.equal(
      database.prepare("SELECT selected_account_id FROM account_settings").get()
        ?.selected_account_id,
      earlierWatch.id,
    );
    assert.equal(
      database.prepare("PRAGMA user_version").get()?.user_version,
      PUBLIC_DATABASE_SCHEMA_VERSION,
    );
    database.close();
  });

  test("excludes deletion-pending secrets from v9 account selection backfill", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabaseThroughV35(adapter);
    dropV26PhaseOnePersistenceFixture(database);
    database.exec(
      "DROP TABLE asset_price_observations; DROP TABLE asset_balance_observations; DROP TABLE account_profiles; DROP TABLE account_settings",
    );
    const pending = createSecretAccount({
      type: "private-key",
      address: "0x0000000000000000000000000000000000000004",
      vaultId: "44444444444444444444444444444444",
      derivationPath: null,
    });
    database
      .prepare(
        `INSERT INTO vaults
           (id, kind, created_at, deletion_requested_at)
         VALUES (?, 'private-key', 1, 2)`,
      )
      .run(pending.vaultId);
    database
      .prepare(
        `INSERT INTO accounts
           (id, type, address, vault_id, derivation_path, created_at)
         VALUES (?, 'private-key', ?, ?, NULL, 1)`,
      )
      .run(pending.id, pending.address, pending.vaultId);
    database.exec("PRAGMA user_version = 9");

    await migratePublicDatabase(adapter);

    assert.equal(
      database.prepare("SELECT selected_account_id FROM account_settings").get()
        ?.selected_account_id,
      null,
    );
    database.close();
  });

  test("rejects spoofed pre-v10 account settings and rolls back", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    database.exec(`
      DROP TABLE account_settings;
      CREATE VIEW account_settings AS
        SELECT 1 AS singleton, NULL AS selected_account_id;
      PRAGMA user_version = 9;
    `);

    await assert.rejects(() => migratePublicDatabase(adapter));
    assert.equal(
      database.prepare("PRAGMA user_version").get()?.user_version,
      9,
    );
    assert.equal(
      database
        .prepare(
          "SELECT type FROM sqlite_master WHERE name = 'account_settings'",
        )
        .get()?.type,
      "view",
    );
    database.close();
  });

  test("fails closed for current-v12 account settings schema and semantic corruption", async () => {
    const schema = new DatabaseSync(":memory:");
    const schemaAdapter = sqliteAdapter(schema);
    await migratePublicDatabase(schemaAdapter);
    schema.exec(`
      DROP TABLE account_settings;
      CREATE TABLE account_settings (
        singleton INTEGER PRIMARY KEY NOT NULL CHECK (singleton = 1),
        selected_account_id TEXT
      ) STRICT;
      INSERT INTO account_settings VALUES (1, NULL);
    `);
    await assert.rejects(() => migratePublicDatabase(schemaAdapter));
    assert.equal(
      schema.prepare("PRAGMA user_version").get()?.user_version,
      PUBLIC_DATABASE_SCHEMA_VERSION,
    );
    schema.close();

    const unset = new DatabaseSync(":memory:");
    const unsetAdapter = sqliteAdapter(unset);
    await migratePublicDatabase(unsetAdapter);
    const live = createWatchOnlyAccount(
      "0x0000000000000000000000000000000000000007",
    );
    unset
      .prepare(
        "INSERT INTO accounts (id, type, address, created_at) VALUES (?, 'watch', ?, 1)",
      )
      .run(live.id, live.address);
    await assert.rejects(() => migratePublicDatabase(unsetAdapter));
    assert.equal(
      unset.prepare("PRAGMA user_version").get()?.user_version,
      PUBLIC_DATABASE_SCHEMA_VERSION,
    );
    unset.close();

    const row = new DatabaseSync(":memory:");
    const rowAdapter = sqliteAdapter(row);
    await migratePublicDatabase(rowAdapter);
    const pending = createSecretAccount({
      type: "private-key",
      address: "0x0000000000000000000000000000000000000005",
      vaultId: "55555555555555555555555555555555",
      derivationPath: null,
    });
    row
      .prepare(
        `INSERT INTO vaults
           (id, kind, created_at, deletion_requested_at)
         VALUES (?, 'private-key', 1, 2)`,
      )
      .run(pending.vaultId);
    row
      .prepare(
        `INSERT INTO accounts
           (id, type, address, vault_id, derivation_path, created_at)
         VALUES (?, 'private-key', ?, ?, NULL, 1)`,
      )
      .run(pending.id, pending.address, pending.vaultId);
    row
      .prepare("UPDATE account_settings SET selected_account_id = ?")
      .run(pending.id);

    await assert.rejects(() => migratePublicDatabase(rowAdapter));
    assert.equal(
      row.prepare("PRAGMA user_version").get()?.user_version,
      PUBLIC_DATABASE_SCHEMA_VERSION,
    );
    row.close();
  });

  test("rejects account-settings triggers and restricts selected-account deletion", async () => {
    for (const temporary of [false, true]) {
      const database = new DatabaseSync(":memory:");
      const adapter = sqliteAdapter(database);
      await migratePublicDatabase(adapter);
      database.exec(`
        CREATE ${temporary ? "TEMP" : ""} TRIGGER account_settings_spoof
        AFTER UPDATE ON account_settings BEGIN SELECT 1; END;
      `);
      await assert.rejects(() => migratePublicDatabase(adapter));
      database.close();
    }

    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    const account = createWatchOnlyAccount(
      "0x0000000000000000000000000000000000000006",
    );
    database
      .prepare(
        "INSERT INTO accounts (id, type, address, created_at) VALUES (?, 'watch', ?, 1)",
      )
      .run(account.id, account.address);
    database
      .prepare("UPDATE account_settings SET selected_account_id = ?")
      .run(account.id);
    assert.throws(() =>
      database.prepare("DELETE FROM accounts WHERE id = ?").run(account.id),
    );
    database.close();
  });

  test("rejects legacy transaction triggers and abandoned migration artifacts", async () => {
    const triggered = new DatabaseSync(":memory:");
    const triggeredAdapter = sqliteAdapter(triggered);
    await migratePublicDatabase(triggeredAdapter);
    downgradeTransactionOperationsToV8(triggered);
    triggered.exec(`
      CREATE TRIGGER transaction_operations_spoof
      AFTER INSERT ON transaction_operations BEGIN SELECT 1; END;
    `);
    await assert.rejects(() => migratePublicDatabase(triggeredAdapter));
    assert.equal(
      triggered.prepare("PRAGMA user_version").get()?.user_version,
      8,
    );
    triggered.close();

    for (const temporary of [false, true]) {
      const artifact = new DatabaseSync(":memory:");
      const artifactAdapter = sqliteAdapter(artifact);
      await migratePublicDatabase(artifactAdapter);
      artifact.exec(
        `CREATE ${temporary ? "TEMP" : ""} TABLE TRANSACTION_OPERATIONS_V8 (operation_id TEXT);`,
      );
      await assert.rejects(() => migratePublicDatabase(artifactAdapter));
      assert.equal(
        artifact.prepare("PRAGMA user_version").get()?.user_version,
        PUBLIC_DATABASE_SCHEMA_VERSION,
      );
      artifact.close();
    }
  });

  test("rejects spoofed pre-v8 custom ERC-20 objects and rolls back", async () => {
    for (const spoof of [
      "CREATE TABLE custom_erc20_definitions (chain_id TEXT PRIMARY KEY)",
      "CREATE VIEW custom_erc20_definitions AS SELECT 'eip155:1' AS chain_id",
    ]) {
      const database = new DatabaseSync(":memory:");
      const adapter = sqliteAdapter(database);
      await migratePublicDatabase(adapter);
      database.exec(
        "DROP TABLE account_settings; DROP TABLE custom_erc20_definitions",
      );
      database.exec(`${spoof}; PRAGMA user_version = 7;`);

      await assert.rejects(() => migratePublicDatabase(adapter));
      assert.equal(
        database.prepare("PRAGMA user_version").get()?.user_version,
        7,
      );
      assert.equal(
        database
          .prepare(
            "SELECT type FROM sqlite_master WHERE name = 'custom_erc20_definitions'",
          )
          .get()?.type,
        spoof.startsWith("CREATE TABLE") ? "table" : "view",
      );
      database.close();
    }
  });

  test("fails closed for current-v12 custom ERC-20 schema and index corruption", async () => {
    const schema = new DatabaseSync(":memory:");
    const schemaAdapter = sqliteAdapter(schema);
    await migratePublicDatabase(schemaAdapter);
    schema.exec(`
      DROP TABLE custom_erc20_definitions;
      CREATE TABLE custom_erc20_definitions (
        chain_id TEXT NOT NULL,
        contract_address_key TEXT NOT NULL,
        contract_address TEXT NOT NULL,
        name TEXT NOT NULL,
        symbol TEXT NOT NULL,
        decimals INTEGER NOT NULL,
        metadata_trust TEXT NOT NULL,
        observation_source TEXT NOT NULL,
        total_supply_word TEXT NOT NULL,
        config_fingerprint TEXT NOT NULL,
        evidence_fingerprint TEXT NOT NULL,
        anchor_number TEXT NOT NULL,
        anchor_hash TEXT NOT NULL,
        observed_at INTEGER NOT NULL,
        user_accepted_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (chain_id, contract_address_key)
      ) STRICT;
      CREATE INDEX custom_erc20_definitions_contract_lookup
        ON custom_erc20_definitions(contract_address_key, chain_id);
    `);
    await assert.rejects(() => migratePublicDatabase(schemaAdapter));
    assert.equal(
      schema.prepare("PRAGMA user_version").get()?.user_version,
      PUBLIC_DATABASE_SCHEMA_VERSION,
    );
    schema.close();

    const index = new DatabaseSync(":memory:");
    const indexAdapter = sqliteAdapter(index);
    await migratePublicDatabase(indexAdapter);
    index.exec(`
      DROP INDEX custom_erc20_definitions_contract_lookup;
      CREATE INDEX custom_erc20_definitions_contract_lookup
        ON custom_erc20_definitions(chain_id, contract_address_key);
    `);
    await assert.rejects(() => migratePublicDatabase(indexAdapter));
    assert.equal(
      index.prepare("PRAGMA user_version").get()?.user_version,
      PUBLIC_DATABASE_SCHEMA_VERSION,
    );
    index.close();
  });

  test("preserves quoted literal case while validating the custom ERC-20 schema", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    const tableSql = String(
      database
        .prepare(
          "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'custom_erc20_definitions'",
        )
        .get()?.sql,
    );
    const indexSql = String(
      database
        .prepare(
          "SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'custom_erc20_definitions_contract_lookup'",
        )
        .get()?.sql,
    );
    assert.match(tableSql, /'local-unverified'/);
    database.exec("DROP TABLE custom_erc20_definitions");
    database.exec(
      `${tableSql.replace("'local-unverified'", "'LOCAL-UNVERIFIED'")}; ${indexSql};`,
    );

    await assert.rejects(() => migratePublicDatabase(adapter));
    assert.equal(
      database.prepare("PRAGMA user_version").get()?.user_version,
      PUBLIC_DATABASE_SCHEMA_VERSION,
    );
    database.close();
  });

  test("rejects every trigger attached to custom ERC-20 storage", async () => {
    for (const temporary of [false, true]) {
      const database = new DatabaseSync(":memory:");
      const adapter = sqliteAdapter(database);
      await migratePublicDatabase(adapter);
      database.exec(`
        CREATE ${temporary ? "TEMP" : ""} TRIGGER custom_erc20_definitions_spoof
        AFTER INSERT ON CUSTOM_ERC20_DEFINITIONS
        BEGIN
          SELECT 1;
        END;
      `);

      await assert.rejects(() => migratePublicDatabase(adapter));
      assert.equal(
        database.prepare("PRAGMA user_version").get()?.user_version,
        PUBLIC_DATABASE_SCHEMA_VERSION,
      );
      database.close();
    }
  });

  test("fails closed for current-v12 custom ERC-20 row corruption", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    const chain = DEFAULT_EVM_CHAINS[0]!;
    const observation = createCustomErc20MetadataObservation({
      definition: createUnverifiedErc20AssetDefinition({
        chainId: chain.id,
        contractAddress: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
        name: "USD Coin",
        symbol: "USDC",
        decimals: 6,
      }),
      totalSupplyBaseUnits: 1_000_000n,
      configFingerprint: computeRpcConfigFingerprint({
        chainId: chain.id,
        endpoints: chain.rpcEndpoints,
      }),
      anchor: { number: 1n, hash: `0x${"ab".repeat(32)}` },
      observedAtMs: 1_000,
    });
    await insertAcceptedCustomErc20Definition(adapter, observation, 2_000);
    database
      .prepare("UPDATE custom_erc20_definitions SET evidence_fingerprint = ?")
      .run(`0x${"ff".repeat(32)}`);

    await assert.rejects(() => migratePublicDatabase(adapter));
    assert.equal(
      database.prepare("PRAGMA user_version").get()?.user_version,
      PUBLIC_DATABASE_SCHEMA_VERSION,
    );
    database.close();
  });

  test("checks the custom ERC-20 capacity before trusting any row", async () => {
    const database = new DatabaseSync(":memory:");
    const queries: string[] = [];
    const adapter = sqliteAdapter(database, (sql) => queries.push(sql));
    await migratePublicDatabase(adapter);
    queries.length = 0;
    const insert = database.prepare(`
      INSERT INTO custom_erc20_definitions VALUES (
        'eip155:1', ?,
        '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
        'Token', 'TOK', 18, 'local-unverified',
        'configured-rpc-observation', ?, ?, ?, '0x1', ?, 1, 2, 2, 2
      )
    `);
    database.exec("BEGIN");
    for (let index = 1; index <= MAX_CUSTOM_ERC20_DEFINITIONS + 1; index += 1) {
      insert.run(
        `0x${index.toString(16).padStart(40, "0")}`,
        `0x${"00".repeat(32)}`,
        `0x${"11".repeat(32)}`,
        `0x${"22".repeat(32)}`,
        `0x${"33".repeat(32)}`,
      );
    }
    database.exec("COMMIT");
    await assert.rejects(() => migratePublicDatabase(adapter));
    const rowQuery = queries.find(
      (sql) =>
        sql.includes("FROM custom_erc20_definitions") &&
        sql.includes("ORDER BY chain_id"),
    );
    assert.match(rowQuery ?? "", /LIMIT 1001\s*$/);
    assert.equal(
      database.prepare("PRAGMA user_version").get()?.user_version,
      PUBLIC_DATABASE_SCHEMA_VERSION,
    );
    database.close();
  });

  test("rejects a spoofed pre-v7 transaction outbox and rolls back", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    database.exec(`
      DROP TABLE account_settings;
      DROP TABLE transaction_operations;
      CREATE TABLE transaction_operations (operation_id TEXT PRIMARY KEY);
      PRAGMA user_version = 6;
    `);

    await assert.rejects(() => migratePublicDatabase(adapter));
    assert.equal(
      database.prepare("PRAGMA user_version").get()?.user_version,
      6,
    );
    assert.equal(
      database
        .prepare(
          "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'transaction_operations'",
        )
        .get()?.sql,
      "CREATE TABLE transaction_operations (operation_id TEXT PRIMARY KEY)",
    );
    database.close();
  });

  test("fails closed for current transaction outbox schema and row corruption", async () => {
    const malformedSchema = new DatabaseSync(":memory:");
    const schemaAdapter = sqliteAdapter(malformedSchema);
    await migratePublicDatabase(schemaAdapter);
    malformedSchema.exec(`
      DROP TABLE transaction_operations;
      CREATE TABLE transaction_operations (
        operation_id TEXT PRIMARY KEY NOT NULL,
        chain_id TEXT NOT NULL,
        config_fingerprint TEXT NOT NULL,
        preflight_fingerprint TEXT NOT NULL,
        signer_id TEXT NOT NULL,
        signer_address TEXT NOT NULL,
        unsigned_transaction TEXT NOT NULL,
        state TEXT NOT NULL,
        raw_transaction TEXT,
        hash TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      ) STRICT;
    `);
    await assert.rejects(() => migratePublicDatabase(schemaAdapter));
    assert.equal(
      malformedSchema.prepare("PRAGMA user_version").get()?.user_version,
      PUBLIC_DATABASE_SCHEMA_VERSION,
    );
    malformedSchema.close();

    const malformedRow = new DatabaseSync(":memory:");
    const rowAdapter = sqliteAdapter(malformedRow);
    await migratePublicDatabase(rowAdapter);
    malformedRow.exec("PRAGMA ignore_check_constraints = ON");
    malformedRow
      .prepare(
        `INSERT INTO transaction_operations ${legacyOutboxColumns} VALUES (
           'txop:00000000000000000000000000000001',
           'native-transfer-type2-v1', 'eip155:1', ?, ?, ?, ?,
           ?, 'signed', ?, ?, 1, 2
         )`,
      )
      .run(
        `0x${"11".repeat(32)}`,
        `0x${"22".repeat(32)}`,
        `local:${"ab".repeat(16)}:${migrationSigner.address.toLowerCase()}`,
        migrationSigner.address,
        migrationUnsigned,
        migrationRaw,
        `0x${"00".repeat(32)}`,
      );
    malformedRow.exec("PRAGMA ignore_check_constraints = OFF");
    await assert.rejects(() => migratePublicDatabase(rowAdapter));
    assert.equal(
      malformedRow.prepare("PRAGMA user_version").get()?.user_version,
      PUBLIC_DATABASE_SCHEMA_VERSION,
    );
    malformedRow.close();
  });

  test("rejects a current-v12 transaction table with an inert spoofed CHECK", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    const validSql = String(
      database
        .prepare(
          "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'transaction_operations'",
        )
        .get()?.sql,
    );
    const spoofedSql = validSql.replace("length(operation_id) = 37", "1 = 1");
    assert.notEqual(spoofedSql, validSql);
    database.exec("DROP TABLE transaction_operations");
    database.exec(spoofedSql);

    await assert.rejects(() => migratePublicDatabase(adapter));
    assert.equal(
      database.prepare("PRAGMA user_version").get()?.user_version,
      PUBLIC_DATABASE_SCHEMA_VERSION,
    );
    database.close();
  });

  test("rejects a malformed pre-v6 accounts table before trusting the upgrade", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    database.exec(`
      DROP TABLE account_settings;
      DROP TABLE accounts;
      CREATE TABLE accounts (
        id TEXT PRIMARY KEY NOT NULL,
        type TEXT NOT NULL CHECK (type IN ('watch', 'seed', 'private-key')),
        address TEXT NOT NULL COLLATE NOCASE UNIQUE,
        vault_id TEXT,
        derivation_path TEXT,
        created_at INTEGER NOT NULL,
        CHECK (
          (type = 'watch' AND vault_id IS NULL AND derivation_path IS NULL) OR
          (type = 'seed' AND vault_id IS NOT NULL AND derivation_path IS NOT NULL) OR
          (type = 'private-key' AND vault_id IS NOT NULL AND derivation_path IS NULL)
        )
      );
      ALTER TABLE vaults DROP COLUMN deletion_requested_at;
      PRAGMA user_version = 5;
    `);
    await assert.rejects(() => migratePublicDatabase(adapter));
    assert.equal(
      database.prepare("PRAGMA user_version").get()?.user_version,
      5,
    );
    database.close();
  });

  test("rejects spoofed pre-v6 vault-deletion state and corrupt current rows", async () => {
    const preV6 = new DatabaseSync(":memory:");
    const preV6Adapter = sqliteAdapter(preV6);
    await migratePublicDatabase(preV6Adapter);
    preV6.exec("DROP TABLE account_settings; PRAGMA user_version = 5;");
    await assert.rejects(() => migratePublicDatabase(preV6Adapter));
    assert.equal(preV6.prepare("PRAGMA user_version").get()?.user_version, 5);
    preV6.close();

    const current = new DatabaseSync(":memory:");
    const currentAdapter = sqliteAdapter(current);
    await migratePublicDatabase(currentAdapter);
    current.exec(`
      PRAGMA ignore_check_constraints = ON;
      INSERT INTO vaults (id, kind, created_at, deletion_requested_at)
      VALUES ('0123456789abcdef0123456789abcdef', 'seed', 1, 0);
      PRAGMA ignore_check_constraints = OFF;
    `);
    await assert.rejects(() => migratePublicDatabase(currentAdapter));
    assert.equal(
      current.prepare("PRAGMA user_version").get()?.user_version,
      PUBLIC_DATABASE_SCHEMA_VERSION,
    );
    current.close();
  });

  test("rejects a spoofed pre-v5 contacts table and rolls back", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    database.exec(`
      DROP TABLE account_settings;
      DROP TABLE contacts;
      CREATE TABLE contacts (id TEXT PRIMARY KEY, label TEXT);
      PRAGMA user_version = 4;
    `);

    await assert.rejects(() => migratePublicDatabase(adapter));
    assert.equal(
      database.prepare("PRAGMA user_version").get()?.user_version,
      4,
    );
    assert.equal(
      database
        .prepare(
          "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'contacts'",
        )
        .get()?.sql,
      "CREATE TABLE contacts (id TEXT PRIMARY KEY, label TEXT)",
    );
    database.close();
  });

  test("rejects spoofed pre-v4 chain tables and rolls the upgrade back", async () => {
    const database = v3Database();
    database.exec(`
      CREATE TABLE chains (id TEXT PRIMARY KEY, name TEXT);
      PRAGMA user_version = 3;
    `);

    await assert.rejects(() => migratePublicDatabase(sqliteAdapter(database)));
    assert.equal(
      database.prepare("PRAGMA user_version").get()?.user_version,
      3,
    );
    assert.equal(
      database
        .prepare(
          "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'chains'",
        )
        .get()?.sql,
      "CREATE TABLE chains (id TEXT PRIMARY KEY, name TEXT)",
    );
    assert.equal(
      database
        .prepare(
          "SELECT count(*) AS count FROM sqlite_master WHERE name = 'wallet_settings'",
        )
        .get()?.count,
      0,
    );
    database.close();
  });

  test("fails closed for a current v12 database with corrupt chain settings or schema", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    database.exec("DELETE FROM wallet_settings");

    await assert.rejects(() => migratePublicDatabase(adapter));
    assert.equal(
      database.prepare("PRAGMA user_version").get()?.user_version,
      PUBLIC_DATABASE_SCHEMA_VERSION,
    );

    database.exec(
      "DROP TABLE wallet_settings; CREATE TABLE wallet_settings (singleton INTEGER PRIMARY KEY, selected_chain_id TEXT NOT NULL)",
    );
    await assert.rejects(() => migratePublicDatabase(adapter));
    database.close();
  });

  test("fails closed for current v12 accounts missing composite authority constraints", async () => {
    for (const definition of [
      `id TEXT NOT NULL,
       type TEXT NOT NULL,
       address TEXT NOT NULL,
       vault_id TEXT,
       derivation_path TEXT,
       created_at INTEGER NOT NULL`,
      `id TEXT PRIMARY KEY NOT NULL,
       type TEXT NOT NULL CHECK (type IN ('watch', 'seed', 'private-key')),
       address TEXT NOT NULL COLLATE NOCASE UNIQUE,
       vault_id TEXT,
       derivation_path TEXT,
       created_at INTEGER NOT NULL,
       FOREIGN KEY (vault_id) REFERENCES vaults(id) ON DELETE CASCADE`,
    ]) {
      const database = new DatabaseSync(":memory:");
      const adapter = sqliteAdapter(database);
      await migratePublicDatabase(adapter);
      database.exec(
        `DROP TABLE accounts; CREATE TABLE accounts (${definition});`,
      );
      await assert.rejects(() => migratePublicDatabase(adapter));
      assert.equal(
        database.prepare("PRAGMA user_version").get()?.user_version,
        PUBLIC_DATABASE_SCHEMA_VERSION,
      );
      database.close();
    }
  });

  test("rebuilds spoofed current-v12 signer indexes to their partial constraints", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    database.exec(`
      DROP INDEX accounts_seed_vault_path_unique;
      DROP INDEX accounts_private_key_vault_unique;
      CREATE UNIQUE INDEX accounts_seed_vault_path_unique
        ON accounts(vault_id, derivation_path);
      CREATE UNIQUE INDEX accounts_private_key_vault_unique
        ON accounts(vault_id);
    `);
    await migratePublicDatabase(adapter);
    const indexes = database
      .prepare(
        "SELECT partial FROM pragma_index_list('accounts') WHERE name = ?",
      )
      .all("accounts_seed_vault_path_unique");
    assert.equal(indexes[0]?.partial, 1);
    database.close();
  });

  test("fails closed for a current v12 database with contact schema or row corruption", async () => {
    const schema = new DatabaseSync(":memory:");
    const schemaAdapter = sqliteAdapter(schema);
    await migratePublicDatabase(schemaAdapter);
    schema.exec(`
      ALTER TABLE contacts RENAME TO contacts_valid;
      CREATE TABLE contacts (
        id TEXT PRIMARY KEY NOT NULL,
        label TEXT NOT NULL,
        address TEXT NOT NULL,
        note TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      DROP TABLE contacts_valid;
    `);
    await assert.rejects(() => migratePublicDatabase(schemaAdapter));
    assert.equal(
      schema.prepare("PRAGMA user_version").get()?.user_version,
      PUBLIC_DATABASE_SCHEMA_VERSION,
    );
    schema.close();

    const row = new DatabaseSync(":memory:");
    const rowAdapter = sqliteAdapter(row);
    await migratePublicDatabase(rowAdapter);
    row.exec(`
      PRAGMA ignore_check_constraints = ON;
      INSERT INTO contacts VALUES (
        'contact:00000000000000000000000000000001',
        ' Alice ',
        '0x0000000000000000000000000000000000000001',
        NULL,
        1,
        1,
        NULL
      );
      PRAGMA ignore_check_constraints = OFF;
    `);
    await assert.rejects(() => migratePublicDatabase(rowAdapter));
    assert.equal(
      row.prepare("PRAGMA user_version").get()?.user_version,
      PUBLIC_DATABASE_SCHEMA_VERSION,
    );
    row.close();
  });

  test("fails closed for a current contact outside-check timestamp outside its record bounds", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    database.exec(`
      PRAGMA ignore_check_constraints = ON;
      INSERT INTO contacts VALUES (
        'contact:00000000000000000000000000000001',
        'Alice',
        '0x0000000000000000000000000000000000000001',
        NULL,
        1,
        1,
        2
      );
      PRAGMA ignore_check_constraints = OFF;
    `);
    await assert.rejects(() => migratePublicDatabase(adapter));
    assert.equal(
      database.prepare("PRAGMA user_version").get()?.user_version,
      PUBLIC_DATABASE_SCHEMA_VERSION,
    );
    database.close();
  });

  test("validates contact uniqueness by indexed columns, not index names", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    database.exec(`
      DROP INDEX contacts_address_unique;
      DROP INDEX contacts_label_unique;
      CREATE UNIQUE INDEX renamed_address_constraint
        ON contacts(address COLLATE NOCASE);
      CREATE UNIQUE INDEX renamed_label_constraint
        ON contacts(label COLLATE NOCASE);
    `);
    await migratePublicDatabase(adapter);

    database.exec(`
      DROP INDEX renamed_label_constraint;
      CREATE INDEX nonunique_label_index ON contacts(label COLLATE NOCASE);
    `);
    await assert.rejects(() => migratePublicDatabase(adapter));
    assert.equal(
      database.prepare("PRAGMA user_version").get()?.user_version,
      PUBLIC_DATABASE_SCHEMA_VERSION,
    );
    database.close();
  });

  test("rejects normalized Unicode label collisions missed by SQLite NOCASE", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    database.exec(`
      INSERT INTO contacts VALUES (
        'contact:00000000000000000000000000000001',
        'Ålice',
        '0x0000000000000000000000000000000000000001',
        NULL,
        1,
        1,
        NULL
      );
      INSERT INTO contacts VALUES (
        'contact:00000000000000000000000000000002',
        'åLICE',
        '0x0000000000000000000000000000000000000002',
        NULL,
        1,
        1,
        NULL
      );
    `);

    await assert.rejects(() => migratePublicDatabase(adapter));
    database.close();
  });

  test("rolls back a legacy upgrade before partially creating v4 chain tables", async () => {
    const database = new DatabaseSync(":memory:");
    database.exec(`
      CREATE TABLE accounts (
        id TEXT PRIMARY KEY NOT NULL,
        type TEXT NOT NULL CHECK (type = 'watch'),
        address TEXT NOT NULL COLLATE NOCASE UNIQUE,
        created_at INTEGER NOT NULL CHECK (created_at > 0)
      );
      INSERT INTO accounts VALUES (
        'watch:not-the-address',
        'watch',
        '0x000000000000000000000000000000000000dEaD',
        1
      );
      PRAGMA user_version = 1;
    `);
    await assert.rejects(() => migratePublicDatabase(sqliteAdapter(database)));

    assert.equal(
      database.prepare("PRAGMA user_version").get()?.user_version,
      1,
    );
    assert.equal(
      database
        .prepare(
          "SELECT count(*) AS count FROM sqlite_master WHERE type = 'table' AND name = 'chains'",
        )
        .get()?.count,
      0,
    );
    database.close();
  });
});
