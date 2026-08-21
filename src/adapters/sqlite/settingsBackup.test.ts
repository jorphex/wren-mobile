import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import type { SQLiteDatabase } from "expo-sqlite";

import { createEvmChain } from "../../domain/chain";
import { createWrenMobileSettingsRestoreRequest } from "../../domain/settingsBackup";
import {
  readAppPrivacyCoverPreference,
  subscribeToAppPrivacyCoverPreference,
} from "./appPrivacyCoverPreferences";
import {
  readGlobalBalancePrivacyPreference,
  subscribeToBalancePrivacyPreferences,
} from "./balancePrivacyPreferences";
import {
  readEvmChainRegistry,
  saveEvmChainConfig,
  setEvmChainEnabled,
  setSelectedEvmChain,
} from "./chains";
import { migratePublicDatabase } from "./migrations";
import {
  applyWrenMobileSettingsBackupRestore,
  readWrenMobileSettingsBackupExportSettings,
  readWrenMobileSettingsBackupRestoreTarget,
} from "./settingsBackup";
import {
  readTransactionNotificationPreference,
  setTransactionNotificationPreference,
  subscribeToTransactionNotificationPreference,
} from "./transactionNotificationPreference";

function sqliteAdapter(
  database: DatabaseSync,
  failWalletSettingsWrite = false,
): SQLiteDatabase {
  const adapter = {
    async execAsync(sql: string) {
      database.exec(sql);
    },
    async runAsync(sql: string, parameters?: unknown) {
      if (
        failWalletSettingsWrite &&
        /^\s*UPDATE wallet_settings SET selected_chain_id/u.test(sql)
      ) {
        throw new Error("injected write failure");
      }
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

function customChain() {
  return createEvmChain({
    id: "eip155:31337",
    name: "Local chain",
    nativeCurrency: { name: "Local Ether", symbol: "LETH", decimals: 18 },
    explorer: "https://explorer.local.example",
    rpcEndpoints: [
      { id: "one", url: "https://one.local.example", enabled: true },
      { id: "two", url: "https://two.local.example", enabled: false },
    ],
    source: "custom",
    enabled: true,
    testnet: true,
  });
}

function archive(settings: unknown) {
  return {
    format: "wren-mobile-settings-export",
    version: 1,
    exportedAtMs: 1,
    settings,
  };
}

test("reads the narrow export and refuses to silently replace a custom selection", async () => {
  const native = new DatabaseSync(":memory:");
  const database = sqliteAdapter(native);
  await migratePublicDatabase(database);
  assert.deepEqual(await readWrenMobileSettingsBackupExportSettings(database), {
    balancePrivacy: "visible",
    appPrivacyCover: "off",
    transactionNotifications: "off",
    enabledBuiltInChainIds: ["eip155:1"],
    selectedBuiltInChainId: "eip155:1",
  });
  await saveEvmChainConfig(database, customChain());
  await setSelectedEvmChain(database, "eip155:31337");
  await assert.rejects(() =>
    readWrenMobileSettingsBackupExportSettings(database),
  );
  const target = await readWrenMobileSettingsBackupRestoreTarget(database);
  assert.equal(target.selectedChainId, "eip155:31337");
  assert.ok(target.builtInChainIds.includes("eip155:1"));
  native.close();
});

test("merges only allowlisted settings, preserves custom chains, and signals after commit", async () => {
  const native = new DatabaseSync(":memory:");
  const database = sqliteAdapter(native);
  await migratePublicDatabase(database);
  const custom = customChain();
  await saveEvmChainConfig(database, custom);
  const target = await readWrenMobileSettingsBackupRestoreTarget(database);
  const request = createWrenMobileSettingsRestoreRequest(
    archive({
      balancePrivacy: "hidden",
      appPrivacyCover: "on",
      transactionNotifications: "on",
      enabledBuiltInChainIds: ["eip155:1", "eip155:10"],
      selectedBuiltInChainId: "eip155:10",
    }),
    target,
    "merge",
  );
  let balanceChanges = 0;
  let coverChanges = 0;
  let notificationChanges = 0;
  let committed: unknown;
  const unsubscribeBalance = subscribeToBalancePrivacyPreferences(() => {
    balanceChanges += 1;
  });
  const unsubscribeCover = subscribeToAppPrivacyCoverPreference(() => {
    coverChanges += 1;
  });
  const unsubscribeNotification = subscribeToTransactionNotificationPreference(
    () => {
      notificationChanges += 1;
    },
  );
  assert.deepEqual(
    await applyWrenMobileSettingsBackupRestore(database, request, {
      now: () => 100,
      onCommitted(changes) {
        committed = changes;
      },
    }),
    { status: "applied", targetRevision: target.revision },
  );
  unsubscribeBalance();
  unsubscribeCover();
  unsubscribeNotification();
  assert.equal(await readGlobalBalancePrivacyPreference(database), "hidden");
  assert.equal(await readAppPrivacyCoverPreference(database), "on");
  assert.deepEqual(await readTransactionNotificationPreference(database), {
    preference: "on",
    enabledAtMs: 100,
  });
  const registry = await readEvmChainRegistry(database);
  assert.equal(registry.selected.id, "eip155:10");
  assert.equal(
    registry.chains.find((chain) => chain.id === "eip155:10")?.enabled,
    true,
  );
  assert.deepEqual(
    registry.chains.find((chain) => chain.id === custom.id),
    custom,
  );
  assert.equal(
    native
      .prepare("SELECT count(*) AS count FROM rpc_endpoints WHERE chain_id = ?")
      .get(custom.id)?.count,
    2,
  );
  assert.equal(balanceChanges, 1);
  assert.equal(coverChanges, 1);
  assert.equal(notificationChanges, 1);
  assert.deepEqual(committed, {
    balancePrivacy: true,
    appPrivacyCover: true,
    transactionNotifications: true,
    chains: true,
  });
  native.close();
});

test("replace makes built-in enablement exact while custom enablement stays untouched", async () => {
  const native = new DatabaseSync(":memory:");
  const database = sqliteAdapter(native);
  await migratePublicDatabase(database);
  const custom = customChain();
  await saveEvmChainConfig(database, custom);
  await setEvmChainEnabled(database, "eip155:10", true);
  const target = await readWrenMobileSettingsBackupRestoreTarget(database);
  const request = createWrenMobileSettingsRestoreRequest(
    archive({
      balancePrivacy: "visible",
      appPrivacyCover: "off",
      transactionNotifications: "off",
      enabledBuiltInChainIds: ["eip155:10"],
      selectedBuiltInChainId: "eip155:10",
    }),
    target,
    "replace",
  );
  await applyWrenMobileSettingsBackupRestore(database, request);
  const registry = await readEvmChainRegistry(database);
  assert.equal(registry.selected.id, "eip155:10");
  assert.equal(
    registry.chains.find((chain) => chain.id === "eip155:1")?.enabled,
    false,
  );
  assert.equal(
    registry.chains.find((chain) => chain.id === "eip155:10")?.enabled,
    true,
  );
  assert.equal(
    registry.chains.find((chain) => chain.id === custom.id)?.enabled,
    true,
  );
  native.close();
});

test("uses an in-transaction target revision CAS and never reports stale success", async () => {
  const native = new DatabaseSync(":memory:");
  const database = sqliteAdapter(native);
  await migratePublicDatabase(database);
  const target = await readWrenMobileSettingsBackupRestoreTarget(database);
  const request = createWrenMobileSettingsRestoreRequest(
    archive({
      balancePrivacy: "hidden",
      appPrivacyCover: "on",
      transactionNotifications: "on",
      enabledBuiltInChainIds: ["eip155:1", "eip155:10"],
      selectedBuiltInChainId: "eip155:10",
    }),
    target,
    "merge",
  );
  native.exec(
    "UPDATE balance_privacy_settings SET preference = 'hidden' WHERE singleton = 1",
  );
  const result = await applyWrenMobileSettingsBackupRestore(database, request, {
    now: () => 100,
  });
  assert.equal(result.status, "target-changed");
  assert.equal(await readAppPrivacyCoverPreference(database), "off");
  assert.deepEqual(await readTransactionNotificationPreference(database), {
    preference: "off",
    enabledAtMs: null,
  });
  assert.equal((await readEvmChainRegistry(database)).selected.id, "eip155:1");
  native.close();
});

test("does not backfill a saved notification opt-in time during restore", async () => {
  const native = new DatabaseSync(":memory:");
  const database = sqliteAdapter(native);
  await migratePublicDatabase(database);
  await setTransactionNotificationPreference(database, "on", 7);
  const target = await readWrenMobileSettingsBackupRestoreTarget(database);
  const request = createWrenMobileSettingsRestoreRequest(
    archive({
      balancePrivacy: "visible",
      appPrivacyCover: "off",
      transactionNotifications: "on",
      enabledBuiltInChainIds: ["eip155:1"],
      selectedBuiltInChainId: "eip155:1",
    }),
    target,
    "merge",
  );
  await applyWrenMobileSettingsBackupRestore(database, request, {
    now: () => {
      throw new Error("a persisted opt-in must not be backfilled");
    },
  });
  assert.deepEqual(await readTransactionNotificationPreference(database), {
    preference: "on",
    enabledAtMs: 7,
  });
  native.close();
});

test("rolls every write back and emits no notifications when a later allowlisted write fails", async () => {
  const native = new DatabaseSync(":memory:");
  const healthy = sqliteAdapter(native);
  await migratePublicDatabase(healthy);
  const target = await readWrenMobileSettingsBackupRestoreTarget(healthy);
  const request = createWrenMobileSettingsRestoreRequest(
    archive({
      balancePrivacy: "hidden",
      appPrivacyCover: "on",
      transactionNotifications: "on",
      enabledBuiltInChainIds: ["eip155:1", "eip155:10"],
      selectedBuiltInChainId: "eip155:10",
    }),
    target,
    "merge",
  );
  const failing = sqliteAdapter(native, true);
  let signals = 0;
  const unsubscriptions = [
    subscribeToBalancePrivacyPreferences(() => {
      signals += 1;
    }),
    subscribeToAppPrivacyCoverPreference(() => {
      signals += 1;
    }),
    subscribeToTransactionNotificationPreference(() => {
      signals += 1;
    }),
  ];
  await assert.rejects(() =>
    applyWrenMobileSettingsBackupRestore(failing, request, { now: () => 100 }),
  );
  unsubscriptions.forEach((unsubscribe) => unsubscribe());
  assert.equal(signals, 0);
  assert.equal(await readGlobalBalancePrivacyPreference(healthy), "visible");
  assert.equal(await readAppPrivacyCoverPreference(healthy), "off");
  assert.deepEqual(await readTransactionNotificationPreference(healthy), {
    preference: "off",
    enabledAtMs: null,
  });
  assert.equal((await readEvmChainRegistry(healthy)).selected.id, "eip155:1");
  native.close();
});
