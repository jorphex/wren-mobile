import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, test } from "node:test";

import type { SQLiteDatabase } from "expo-sqlite";
import { getAddress, toBeHex } from "ethers";

import { computeRpcConfigFingerprint } from "../rpc/router";
import { createWatchOnlyAccount } from "../../domain/account";
import { createUnverifiedErc20AssetDefinition } from "../../domain/asset";
import {
  createCustomErc20MetadataObservation,
  type CustomErc20MetadataObservation,
} from "../../domain/customErc20Metadata";
import { createEvmChain, DEFAULT_EVM_CHAINS } from "../../domain/chain";
import {
  deleteCustomEvmChain,
  saveEvmChainConfig,
  setEvmChainEnabled,
} from "./chains";
import {
  decodeStoredCustomErc20DefinitionRow,
  deleteCustomErc20Definition,
  insertAcceptedCustomErc20Definition,
  listCustomErc20Definitions,
  listCustomErc20DefinitionsInTransaction,
  MAX_CUSTOM_ERC20_DEFINITIONS,
  readEnabledCustomErc20Definition,
  type CustomErc20DefinitionRow,
} from "./customErc20Definitions";
import { migratePublicDatabase } from "./migrations";
import { listHiddenBalanceAssets } from "./balancePrivacyPreferences";
import { saveWatchOnlyAccount } from "./watchOnlyAccounts";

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

const mainnet = DEFAULT_EVM_CHAINS[0]!;
const base = DEFAULT_EVM_CHAINS.find(({ id }) => id === "eip155:8453")!;
const USDC = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const SELECT_STORED_ROW = `
  SELECT chain_id, contract_address_key, contract_address, name, symbol,
         decimals, metadata_trust, observation_source, total_supply_word,
         config_fingerprint, evidence_fingerprint, anchor_number, anchor_hash,
         observed_at, user_accepted_at, created_at, updated_at
  FROM custom_erc20_definitions`;

function observation(
  chain = mainnet,
  contractAddress = USDC,
  overrides: Readonly<{
    name?: string;
    symbol?: string;
    observedAtMs?: number;
    totalSupplyBaseUnits?: bigint;
  }> = {},
): CustomErc20MetadataObservation {
  return createCustomErc20MetadataObservation({
    definition: createUnverifiedErc20AssetDefinition({
      chainId: chain.id,
      contractAddress,
      name: overrides.name ?? "USD Coin",
      symbol: overrides.symbol ?? "USDC",
      decimals: 6,
    }),
    totalSupplyBaseUnits: overrides.totalSupplyBaseUnits ?? 1_000_000n,
    configFingerprint: computeRpcConfigFingerprint({
      chainId: chain.id,
      endpoints: chain.rpcEndpoints,
    }),
    anchor: { number: 20_000_000n, hash: `0x${"ab".repeat(32)}` },
    observedAtMs: overrides.observedAtMs ?? 1_700_000_000_000,
  });
}

describe("SQLite custom ERC-20 definitions", () => {
  test("inserts, deeply revalidates, and stably lists accepted observations", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    const second = observation(
      mainnet,
      "0xdAC17F958D2ee523a2206206994597C13D831ec7",
      { name: "Tether USD", symbol: "USDT" },
    );
    const first = observation();

    const storedSecond = await insertAcceptedCustomErc20Definition(
      adapter,
      second,
      second.observedAtMs + 20,
    );
    const storedFirst = await insertAcceptedCustomErc20Definition(
      adapter,
      first,
      first.observedAtMs + 10,
    );
    assert.equal(
      storedFirst.observation.evidenceFingerprint,
      first.evidenceFingerprint,
    );
    assert.equal(storedFirst.userAcceptedAtMs, first.observedAtMs + 10);
    assert.equal(storedFirst.createdAtMs, storedFirst.userAcceptedAtMs);
    assert.equal(storedFirst.updatedAtMs, storedFirst.userAcceptedAtMs);
    assert.notEqual(storedFirst.observation, first);
    assert.equal(Object.isFrozen(storedFirst), true);
    assert.equal(Object.isFrozen(storedFirst.observation), true);

    const listed = await listCustomErc20Definitions(adapter);
    assert.equal(Object.isFrozen(listed), true);
    assert.deepEqual(
      listed.map((entry) => entry.observation.definition.contractAddress),
      [
        second.definition.contractAddress,
        first.definition.contractAddress,
      ].sort((left, right) =>
        left.toLowerCase().localeCompare(right.toLowerCase()),
      ),
    );
    assert.deepEqual(storedSecond, listed[1]);
    database.close();
  });

  test("captures each exact stored row descriptor once without ordinary reads", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    const observed = observation();
    await insertAcceptedCustomErc20Definition(
      adapter,
      observed,
      observed.observedAtMs + 1,
    );
    const row = database.prepare(SELECT_STORED_ROW).get();
    assert.ok(row);

    let ordinaryReads = 0;
    const descriptorReads = new Map<PropertyKey, number>();
    const proxy = new Proxy(row, {
      get() {
        ordinaryReads += 1;
        throw new Error("ordinary reads are forbidden");
      },
      getOwnPropertyDescriptor(target, key) {
        descriptorReads.set(key, (descriptorReads.get(key) ?? 0) + 1);
        return Reflect.getOwnPropertyDescriptor(target, key);
      },
    });
    assert.equal(
      decodeStoredCustomErc20DefinitionRow(
        proxy as unknown as CustomErc20DefinitionRow,
      ).observation.evidenceFingerprint,
      observed.evidenceFingerprint,
    );
    assert.equal(ordinaryReads, 0);
    assert.equal(descriptorReads.size, 17);
    assert.equal(
      [...descriptorReads.values()].every((count) => count === 1),
      true,
    );

    let accessorInvoked = false;
    const accessor = { ...row };
    Object.defineProperty(accessor, "name", {
      enumerable: true,
      get() {
        accessorInvoked = true;
        return observed.definition.name;
      },
    });
    assert.throws(() =>
      decodeStoredCustomErc20DefinitionRow(
        accessor as unknown as CustomErc20DefinitionRow,
      ),
    );
    assert.equal(accessorInvoked, false);
    assert.throws(() =>
      decodeStoredCustomErc20DefinitionRow({
        ...row,
        extra: true,
      } as unknown as CustomErc20DefinitionRow),
    );
    assert.throws(() =>
      decodeStoredCustomErc20DefinitionRow(
        Object.assign(
          Object.create({ inherited: true }),
          row,
        ) as unknown as CustomErc20DefinitionRow,
      ),
    );
    const symbolic = { ...row, [Symbol("extra")]: true };
    assert.throws(() =>
      decodeStoredCustomErc20DefinitionRow(
        symbolic as unknown as CustomErc20DefinitionRow,
      ),
    );
    database.close();
  });

  test("rejects stored display metadata byte drift", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    const observed = observation(mainnet, USDC, { name: "Å Token" });
    await insertAcceptedCustomErc20Definition(
      adapter,
      observed,
      observed.observedAtMs + 1,
    );

    database
      .prepare("UPDATE custom_erc20_definitions SET symbol = ?")
      .run(` ${observed.definition.symbol} `);
    await assert.rejects(() => listCustomErc20Definitions(adapter));

    database
      .prepare("UPDATE custom_erc20_definitions SET symbol = ?, name = ?")
      .run(observed.definition.symbol, "A\u030A Token");
    await assert.rejects(() => listCustomErc20Definitions(adapter));
    database.close();
  });

  test("bounds the management list query before row materialization", async () => {
    const database = new DatabaseSync(":memory:");
    const queries: string[] = [];
    const adapter = sqliteAdapter(database, (sql) => queries.push(sql));
    await migratePublicDatabase(adapter);
    queries.length = 0;

    assert.deepEqual(await listCustomErc20Definitions(adapter), []);
    const rowQuery = queries.find((sql) =>
      sql.includes("FROM custom_erc20_definitions"),
    );
    assert.match(rowQuery ?? "", /LIMIT 1001\s*$/);
    database.close();
  });

  test("shares the bounded decoder with a caller-owned exact transaction", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    const observed = observation();
    await insertAcceptedCustomErc20Definition(
      adapter,
      observed,
      observed.observedAtMs + 1,
    );

    let listed: Awaited<
      ReturnType<typeof listCustomErc20DefinitionsInTransaction>
    > = [];
    await adapter.withExclusiveTransactionAsync(async (transaction) => {
      listed = await listCustomErc20DefinitionsInTransaction(transaction);
    });

    assert.equal(listed.length, 1);
    assert.equal(
      listed[0]?.observation.evidenceFingerprint,
      observed.evidenceFingerprint,
    );
    assert.equal(Object.isFrozen(listed), true);
    database.close();
  });

  test("returns current enabled chain and record in one atomic read", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    const observed = observation();
    await insertAcceptedCustomErc20Definition(
      adapter,
      observed,
      observed.observedAtMs + 1,
    );

    const read = await readEnabledCustomErc20Definition(
      adapter,
      mainnet.id,
      observed.definition.contractAddress,
    );
    assert.ok(read);
    assert.deepEqual(read.chain, mainnet);
    assert.equal(
      read.record.observation.evidenceFingerprint,
      observed.evidenceFingerprint,
    );
    assert.equal(Object.isFrozen(read), true);
    assert.equal(
      await readEnabledCustomErc20Definition(
        adapter,
        mainnet.id,
        "0xdAC17F958D2ee523a2206206994597C13D831ec7",
      ),
      null,
    );
    database.close();
  });

  test("retains disabled-chain rows, suppresses enabled reads, and restores them", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    await setEvmChainEnabled(adapter, base.id, true);
    const enabledBase = { ...base, enabled: true };
    const observed = observation(enabledBase);
    await insertAcceptedCustomErc20Definition(
      adapter,
      observed,
      observed.observedAtMs + 1,
    );

    await setEvmChainEnabled(adapter, base.id, false);
    assert.equal(
      await readEnabledCustomErc20Definition(
        adapter,
        base.id,
        observed.definition.contractAddress,
      ),
      null,
    );
    assert.equal((await listCustomErc20Definitions(adapter)).length, 1);

    await setEvmChainEnabled(adapter, base.id, true);
    assert.ok(
      await readEnabledCustomErc20Definition(
        adapter,
        base.id,
        observed.definition.contractAddress,
      ),
    );
    database.close();
  });

  test("allows the same address across chains and duplicate display metadata", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    await setEvmChainEnabled(adapter, base.id, true);
    const enabledBase = { ...base, enabled: true };
    const ethereum = observation(mainnet, USDC, {
      name: "Same",
      symbol: "SAME",
    });
    const onBase = observation(enabledBase, USDC, {
      name: "Same",
      symbol: "SAME",
    });
    await insertAcceptedCustomErc20Definition(
      adapter,
      ethereum,
      ethereum.observedAtMs + 1,
    );
    await insertAcceptedCustomErc20Definition(
      adapter,
      onBase,
      onBase.observedAtMs + 1,
    );
    assert.deepEqual(
      (await listCustomErc20Definitions(adapter)).map(
        (entry) => entry.observation.definition.chainId,
      ),
      [mainnet.id, base.id].sort(),
    );
    database.close();
  });

  test("is idempotent only for exact evidence and never overwrites conflicts", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    const observed = observation();
    const original = await insertAcceptedCustomErc20Definition(
      adapter,
      observed,
      observed.observedAtMs + 1,
    );
    const repeated = await insertAcceptedCustomErc20Definition(
      adapter,
      observed,
      observed.observedAtMs + 999,
    );
    assert.deepEqual(repeated, original);

    const conflicting = observation(mainnet, USDC, { name: "Different" });
    await assert.rejects(() =>
      insertAcceptedCustomErc20Definition(
        adapter,
        conflicting,
        conflicting.observedAtMs + 1,
      ),
    );
    assert.deepEqual(await listCustomErc20Definitions(adapter), [original]);
    database.close();
  });

  test("rejects exact existing evidence after its chain configuration changes", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    const observed = observation();
    await insertAcceptedCustomErc20Definition(
      adapter,
      observed,
      observed.observedAtMs + 1,
    );
    database
      .prepare(
        "UPDATE rpc_endpoints SET url = ? WHERE chain_id = ? AND position = 0",
      )
      .run("https://changed.example", mainnet.id);

    await assert.rejects(() =>
      insertAcceptedCustomErc20Definition(
        adapter,
        observed,
        observed.observedAtMs + 2,
      ),
    );
    assert.equal((await listCustomErc20Definitions(adapter)).length, 1);
    database.close();
  });

  test("requires enabled matching current configuration and valid acceptance time", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    const disabledObservation = observation(base);
    await assert.rejects(() =>
      insertAcceptedCustomErc20Definition(
        adapter,
        disabledObservation,
        disabledObservation.observedAtMs + 1,
      ),
    );

    const baseline = observation();
    const staleConfig = createCustomErc20MetadataObservation({
      definition: baseline.definition,
      totalSupplyBaseUnits: baseline.totalSupplyBaseUnits,
      configFingerprint: `0x${"ff".repeat(32)}`,
      anchor: baseline.anchor,
      observedAtMs: baseline.observedAtMs,
    });
    await assert.rejects(() =>
      insertAcceptedCustomErc20Definition(
        adapter,
        staleConfig,
        staleConfig.observedAtMs + 1,
      ),
    );
    const observed = observation();
    await assert.rejects(() =>
      insertAcceptedCustomErc20Definition(
        adapter,
        observed,
        observed.observedAtMs - 1,
      ),
    );
    assert.deepEqual(await listCustomErc20Definitions(adapter), []);
    database.close();
  });

  test("optimistically deletes only the exact evidence and update version", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    const observed = observation();
    const stored = await insertAcceptedCustomErc20Definition(
      adapter,
      observed,
      observed.observedAtMs + 1,
    );
    const request = {
      chainId: observed.definition.chainId,
      contractAddress: observed.definition.contractAddress,
      evidenceFingerprint: observed.evidenceFingerprint,
      expectedUpdatedAtMs: stored.updatedAtMs,
    };
    await assert.rejects(() =>
      deleteCustomErc20Definition(adapter, {
        ...request,
        evidenceFingerprint: `0x${"ff".repeat(32)}`,
      }),
    );
    await assert.rejects(() =>
      deleteCustomErc20Definition(adapter, {
        ...request,
        expectedUpdatedAtMs: request.expectedUpdatedAtMs + 1,
      }),
    );
    let accessorInvoked = false;
    const accessor = { ...request };
    Object.defineProperty(accessor, "expectedUpdatedAtMs", {
      enumerable: true,
      get() {
        accessorInvoked = true;
        return request.expectedUpdatedAtMs;
      },
    });
    await assert.rejects(() => deleteCustomErc20Definition(adapter, accessor));
    assert.equal(accessorInvoked, false);
    let ordinaryReads = 0;
    const proxy = new Proxy(request, {
      get() {
        ordinaryReads += 1;
        throw new Error("ordinary reads are forbidden");
      },
    });
    await deleteCustomErc20Definition(adapter, proxy);
    assert.equal(ordinaryReads, 0);
    assert.deepEqual(await listCustomErc20Definitions(adapter), []);
    await assert.rejects(() => deleteCustomErc20Definition(adapter, request));
    database.close();
  });

  test("purges only the deleted custom token's presentation observations atomically", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    const observed = observation();
    const stored = await insertAcceptedCustomErc20Definition(
      adapter,
      observed,
      observed.observedAtMs + 1,
    );
    const account = createWatchOnlyAccount(
      "0x0000000000000000000000000000000000000001",
    );
    await saveWatchOnlyAccount(adapter, account);
    const assetId = `${observed.definition.chainId}/erc20:${observed.definition.contractAddress.toLowerCase()}`;
    const unrelatedAssetId = `${observed.definition.chainId}/erc20:0xdac17f958d2ee523a2206206994597c13d831ec7`;
    const blockHash = `0x${"ab".repeat(32)}`;
    database
      .prepare(
        `INSERT INTO asset_balance_observations (
           account_id, account_address, chain_id, asset_id,
           config_fingerprint, kind, base_units, decimals,
           block_number, block_hash, retrieved_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, 'erc20', '1', 6, '1', ?, 1, 1)`,
      )
      .run(
        account.id,
        account.address,
        observed.definition.chainId,
        assetId,
        observed.configFingerprint,
        blockHash,
      );
    database
      .prepare(
        `INSERT INTO asset_balance_observations (
           account_id, account_address, chain_id, asset_id,
           config_fingerprint, kind, base_units, decimals,
           block_number, block_hash, retrieved_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, 'erc20', '2', 6, '2', ?, 2, 2)`,
      )
      .run(
        account.id,
        account.address,
        observed.definition.chainId,
        unrelatedAssetId,
        observed.configFingerprint,
        blockHash,
      );
    database
      .prepare(
        `INSERT INTO asset_price_observations (
           chain_id, asset_id, kind, entry_phase, current_usd_micros,
           previous_usd_micros, unavailable_reason, retrieved_at
         ) VALUES (?, ?, 'erc20', 'priced', '1', NULL, NULL, 1)`,
      )
      .run(observed.definition.chainId, assetId);
    database
      .prepare(
        `INSERT INTO asset_price_observations (
           chain_id, asset_id, kind, entry_phase, current_usd_micros,
           previous_usd_micros, unavailable_reason, retrieved_at
         ) VALUES (?, ?, 'erc20', 'priced', '2', NULL, NULL, 2)`,
      )
      .run(observed.definition.chainId, unrelatedAssetId);
    database
      .prepare(
        `INSERT INTO hidden_balance_assets (account_id, chain_id, asset_id)
         VALUES (?, ?, ?)`,
      )
      .run(account.id, observed.definition.chainId, assetId);

    await deleteCustomErc20Definition(adapter, {
      chainId: observed.definition.chainId,
      contractAddress: observed.definition.contractAddress,
      evidenceFingerprint: observed.evidenceFingerprint,
      expectedUpdatedAtMs: stored.updatedAtMs,
    });

    assert.equal(
      database
        .prepare("SELECT count(*) AS count FROM asset_balance_observations")
        .get()?.count,
      1,
    );
    assert.equal(
      database
        .prepare("SELECT count(*) AS count FROM asset_price_observations")
        .get()?.count,
      1,
    );
    assert.equal(
      database
        .prepare(
          "SELECT asset_id FROM asset_balance_observations WHERE asset_id = ?",
        )
        .get(unrelatedAssetId)?.asset_id,
      unrelatedAssetId,
    );
    assert.equal(
      database
        .prepare(
          "SELECT asset_id FROM asset_price_observations WHERE asset_id = ?",
        )
        .get(unrelatedAssetId)?.asset_id,
      unrelatedAssetId,
    );
    assert.deepEqual(await listHiddenBalanceAssets(adapter, account.id), [
      {
        accountId: account.id,
        chainId: observed.definition.chainId,
        assetId,
      },
    ]);
    database.close();
  });

  test("cascades records when a custom chain is deleted", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    const custom = createEvmChain({
      id: "eip155:999999",
      name: "Custom",
      nativeCurrency: { name: "Custom Ether", symbol: "CETH", decimals: 18 },
      rpcEndpoints: [
        { id: "primary", url: "https://rpc.example.com", enabled: true },
      ],
      source: "custom",
      enabled: true,
      testnet: false,
    });
    await saveEvmChainConfig(adapter, custom);
    const observed = observation(custom);
    await insertAcceptedCustomErc20Definition(
      adapter,
      observed,
      observed.observedAtMs + 1,
    );
    await deleteCustomEvmChain(adapter, custom.id);
    assert.deepEqual(await listCustomErc20Definitions(adapter), []);
    database.close();
  });

  test("enforces capacity after exact-existing idempotency", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    let first:
      | Awaited<ReturnType<typeof insertAcceptedCustomErc20Definition>>
      | undefined;
    for (let index = 1; index <= MAX_CUSTOM_ERC20_DEFINITIONS; index += 1) {
      const address = getAddress(toBeHex(index, 20));
      const observed = observation(mainnet, address, {
        name: `Token ${index}`,
        symbol: `T${index}`,
      });
      const stored = await insertAcceptedCustomErc20Definition(
        adapter,
        observed,
        observed.observedAtMs + 1,
      );
      if (index === 1) first = stored;
    }
    assert.ok(first);
    const exact = await insertAcceptedCustomErc20Definition(
      adapter,
      first.observation,
      first.userAcceptedAtMs + 1,
    );
    assert.deepEqual(exact, first);
    const overflow = observation(mainnet, getAddress(toBeHex(1_001, 20)), {
      name: "Overflow",
      symbol: "OVER",
    });
    await assert.rejects(() =>
      insertAcceptedCustomErc20Definition(
        adapter,
        overflow,
        overflow.observedAtMs + 1,
      ),
    );
    assert.equal((await listCustomErc20Definitions(adapter)).length, 1_000);
    database.close();
  });
});
