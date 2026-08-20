import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import type { SQLiteDatabase } from "expo-sqlite";

import { createWatchOnlyAccount } from "../../domain/account";
import { createEvmChain } from "../../domain/chain";
import { migratePublicDatabase } from "./migrations";
import {
  isBalanceAssetHidden,
  listHiddenBalanceAssets,
  readGlobalBalancePrivacyPreference,
  setBalanceAssetHidden,
  setGlobalBalancePrivacyPreference,
  subscribeToBalancePrivacyPreferences,
} from "./balancePrivacyPreferences";
import { deleteCustomEvmChain, saveEvmChainConfig } from "./chains";
import {
  removeWatchOnlyAccount,
  saveWatchOnlyAccount,
} from "./watchOnlyAccounts";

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

const account = createWatchOnlyAccount(
  "0x0000000000000000000000000000000000000001",
);
const mainnetTokenScope = Object.freeze({
  accountId: account.id,
  chainId: "eip155:1",
  assetId: "eip155:1/erc20:0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",
});

test("persists the singleton global preference and signals only committed changes", async () => {
  const native = new DatabaseSync(":memory:");
  const database = sqliteAdapter(native);
  await migratePublicDatabase(database);
  assert.equal(await readGlobalBalancePrivacyPreference(database), "visible");

  let notifications = 0;
  const unsubscribe = subscribeToBalancePrivacyPreferences(() => {
    notifications += 1;
  });
  assert.equal(
    await setGlobalBalancePrivacyPreference(database, "hidden"),
    "hidden",
  );
  assert.equal(
    await setGlobalBalancePrivacyPreference(database, "hidden"),
    "hidden",
  );
  assert.equal(
    await setGlobalBalancePrivacyPreference(database, "visible"),
    "visible",
  );
  unsubscribe();
  assert.equal(notifications, 2);
  native.close();
});

test("hides only strict ERC-20 scopes and cascades account and chain deletion", async () => {
  const native = new DatabaseSync(":memory:");
  const database = sqliteAdapter(native);
  await migratePublicDatabase(database);
  await saveWatchOnlyAccount(database, account);
  assert.equal(await isBalanceAssetHidden(database, mainnetTokenScope), false);
  assert.equal(
    await setBalanceAssetHidden(database, mainnetTokenScope, true),
    true,
  );
  assert.equal(await isBalanceAssetHidden(database, mainnetTokenScope), true);
  assert.deepEqual(await listHiddenBalanceAssets(database, account.id), [
    mainnetTokenScope,
  ]);
  await assert.rejects(() =>
    listHiddenBalanceAssets(database, "not-an-account"),
  );
  await assert.rejects(() =>
    setBalanceAssetHidden(
      database,
      { ...mainnetTokenScope, assetId: "eip155:1/native" },
      true,
    ),
  );

  await removeWatchOnlyAccount(database, account);
  assert.equal(
    native.prepare("SELECT count(*) AS count FROM hidden_balance_assets").get()
      ?.count,
    0,
  );

  await saveWatchOnlyAccount(database, account);
  const custom = createEvmChain({
    id: "eip155:999999",
    name: "Privacy test chain",
    nativeCurrency: { name: "Privacy Ether", symbol: "PETH", decimals: 18 },
    rpcEndpoints: [
      { id: "primary", url: "https://rpc.example.invalid", enabled: true },
    ],
    source: "custom",
    enabled: true,
    testnet: false,
  });
  await saveEvmChainConfig(database, custom);
  const customScope = {
    accountId: account.id,
    chainId: custom.id,
    assetId: `${custom.id}/erc20:0x0000000000000000000000000000000000000001`,
  };
  await setBalanceAssetHidden(database, customScope, true);
  await deleteCustomEvmChain(database, custom.id);
  assert.equal(
    native.prepare("SELECT count(*) AS count FROM hidden_balance_assets").get()
      ?.count,
    0,
  );
  native.close();
});

test("fails closed for malformed or over-cap hidden rows", async () => {
  const native = new DatabaseSync(":memory:");
  const database = sqliteAdapter(native);
  await migratePublicDatabase(database);
  await saveWatchOnlyAccount(database, account);
  native.exec("PRAGMA ignore_check_constraints = ON;");
  native
    .prepare(
      `INSERT INTO hidden_balance_assets (account_id, chain_id, asset_id)
       VALUES (?, 'eip155:1', 'eip155:1/erc20:0xA0b86991c6218b36c1d19d4a2e9eb0ce3606eb48')`,
    )
    .run(account.id);
  native.exec("PRAGMA ignore_check_constraints = OFF;");
  await assert.rejects(() => isBalanceAssetHidden(database, mainnetTokenScope));

  native.exec("DELETE FROM hidden_balance_assets;");
  const insert = native.prepare(
    `INSERT INTO hidden_balance_assets (account_id, chain_id, asset_id)
     VALUES (?, 'eip155:1', ?)`,
  );
  for (let index = 1; index <= 501; index += 1) {
    insert.run(
      account.id,
      `eip155:1/erc20:0x${index.toString(16).padStart(40, "0")}`,
    );
  }
  await assert.rejects(() => isBalanceAssetHidden(database, mainnetTokenScope));
  native.close();
});
