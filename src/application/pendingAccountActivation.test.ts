import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

import type { SQLiteDatabase } from "expo-sqlite";

import { readAccountRegistry } from "../adapters/sqlite/accountRegistry";
import { migratePublicDatabase } from "../adapters/sqlite/migrations";
import { readPendingAccountActivation } from "../adapters/sqlite/pendingAccountActivation";
import {
  admitDerivedSeedAccount,
  admitSecretAccount,
  removeSeedDerivedSigner,
  requestVaultDeletion,
} from "../adapters/sqlite/secretAccounts";
import {
  removeWatchOnlyAccount,
  saveWatchOnlyAccount,
} from "../adapters/sqlite/watchOnlyAccounts";
import {
  createSecretAccount,
  createWatchOnlyAccount,
  type Account,
} from "../domain/account";
import { NativeAuthorityCoordinator } from "./nativeAuthorityCoordinator";
import { settlePendingAccountActivation } from "./pendingAccountActivation";
import { runNativeSecretAccountMutation } from "./nativeSecretAccountAdmission";
import { PendingAccountActivationRequiredError } from "./pendingAccountActivationError";

function sqliteAdapter(database: DatabaseSync): SQLiteDatabase {
  const adapter = {
    async execAsync(sql: string) {
      database.exec(sql);
    },
    async runAsync(sql: string, parameters?: unknown) {
      return database
        .prepare(sql)
        .run((parameters ?? {}) as Record<string, string | number | null>);
    },
    async getFirstAsync(sql: string, parameters?: unknown) {
      return database
        .prepare(sql)
        .get((parameters ?? {}) as Record<string, string | number | null>);
    },
    async getAllAsync(sql: string, parameters?: unknown) {
      return database
        .prepare(sql)
        .all((parameters ?? {}) as Record<string, string | number | null>);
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

function authority(reconciliations: string[]) {
  return new NativeAuthorityCoordinator({
    async lock() {
      reconciliations.push("lock");
    },
    async reconcile(snapshot) {
      reconciliations.push(snapshot.selectedSigner?.address ?? "watch");
      return { recoverableVaultIds: [], pendingBackupVaultIds: [] };
    },
    async getStatus() {
      throw new Error("status is not used by activation settlement");
    },
  });
}

async function settle(database: SQLiteDatabase, withdrawals: Account["id"][]) {
  const reconciliations: string[] = [];
  const result = await settlePendingAccountActivation(
    database,
    authority(reconciliations),
    async (accountId) => {
      withdrawals.push(accountId);
      return {
        accountId,
        localAuthorityDenied: true,
        topics: [],
        remoteDisconnect: "not-needed",
      };
    },
    async () => {},
  );
  return { result, reconciliations };
}

test("a first Watch activation survives a database reopen and settles without WalletConnect withdrawal", async () => {
  const directory = mkdtempSync(join(tmpdir(), "wren-watch-activation-"));
  const path = join(directory, "public.sqlite");
  const account = createWatchOnlyAccount(
    "0x0000000000000000000000000000000000000001",
  );
  try {
    let sqlite = new DatabaseSync(path);
    await migratePublicDatabase(sqliteAdapter(sqlite));
    await saveWatchOnlyAccount(sqliteAdapter(sqlite), account);
    sqlite.close();

    sqlite = new DatabaseSync(path);
    const database = sqliteAdapter(sqlite);
    assert.equal(await readPendingAccountActivation(database), account.id);
    const withdrawals: Account["id"][] = [];
    const settled = await settle(database, withdrawals);
    assert.deepEqual(settled.result, {
      outcome: "settled",
      accountId: account.id,
    });
    assert.deepEqual(withdrawals, []);
    assert.deepEqual(settled.reconciliations, ["lock", "watch"]);
    assert.equal(await readPendingAccountActivation(database), null);
    assert.equal(
      (await readAccountRegistry(database)).selected?.id,
      account.id,
    );
    sqlite.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("native Add activation survives a database reopen and settles the exact account", async () => {
  const directory = mkdtempSync(join(tmpdir(), "wren-add-activation-"));
  const path = join(directory, "public.sqlite");
  const watch = createWatchOnlyAccount(
    "0x0000000000000000000000000000000000000001",
  );
  const account = createSecretAccount({
    type: "private-key",
    vaultId: "01".repeat(16),
    address: "0x0000000000000000000000000000000000000002",
    derivationPath: null,
  });
  try {
    let sqlite = new DatabaseSync(path);
    const firstDatabase = sqliteAdapter(sqlite);
    await migratePublicDatabase(firstDatabase);
    await saveWatchOnlyAccount(firstDatabase, watch);
    await settle(firstDatabase, []);
    await admitSecretAccount(firstDatabase, account);
    sqlite.close();

    sqlite = new DatabaseSync(path);
    const restartedDatabase = sqliteAdapter(sqlite);
    const withdrawals: Account["id"][] = [];
    await settle(restartedDatabase, withdrawals);
    assert.deepEqual(withdrawals, [watch.id]);
    assert.equal(
      (await readAccountRegistry(restartedDatabase)).selected?.id,
      account.id,
    );
    assert.equal(await readPendingAccountActivation(restartedDatabase), null);
    sqlite.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("derived activation survives a database reopen without deriving again", async () => {
  const directory = mkdtempSync(join(tmpdir(), "wren-derived-activation-"));
  const path = join(directory, "public.sqlite");
  const first = createSecretAccount({
    type: "seed",
    vaultId: "02".repeat(16),
    address: "0x0000000000000000000000000000000000000003",
    derivationPath: "m/44'/60'/0'/0/0",
  });
  const derived = createSecretAccount({
    type: "seed",
    vaultId: first.vaultId,
    address: "0x0000000000000000000000000000000000000004",
    derivationPath: "m/44'/60'/0'/0/1",
  });
  try {
    let sqlite = new DatabaseSync(path);
    const firstDatabase = sqliteAdapter(sqlite);
    await migratePublicDatabase(firstDatabase);
    await admitSecretAccount(firstDatabase, first);
    await settle(firstDatabase, []);
    await admitDerivedSeedAccount(firstDatabase, derived);
    sqlite.close();

    sqlite = new DatabaseSync(path);
    const restartedDatabase = sqliteAdapter(sqlite);
    assert.equal(
      await readPendingAccountActivation(restartedDatabase),
      derived.id,
    );
    await settle(restartedDatabase, []);
    assert.equal(
      (await readAccountRegistry(restartedDatabase)).selected?.id,
      derived.id,
    );
    assert.equal(await readPendingAccountActivation(restartedDatabase), null);
    sqlite.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("removal atomically cancels exact Watch, seed-child, and whole-vault intents", async () => {
  const sqlite = new DatabaseSync(":memory:");
  const database = sqliteAdapter(sqlite);
  await migratePublicDatabase(database);

  const watch = createWatchOnlyAccount(
    "0x0000000000000000000000000000000000000010",
  );
  await saveWatchOnlyAccount(database, watch);
  await removeWatchOnlyAccount(database, watch);
  assert.equal(await readPendingAccountActivation(database), null);

  const first = createSecretAccount({
    type: "seed",
    vaultId: "03".repeat(16),
    address: "0x0000000000000000000000000000000000000011",
    derivationPath: "m/44'/60'/0'/0/0",
  });
  const child = createSecretAccount({
    type: "seed",
    vaultId: first.vaultId,
    address: "0x0000000000000000000000000000000000000012",
    derivationPath: "m/44'/60'/0'/0/1",
  });
  await admitSecretAccount(database, first);
  await settle(database, []);
  await admitDerivedSeedAccount(database, child);
  await removeSeedDerivedSigner(database, child);
  assert.equal(await readPendingAccountActivation(database), null);

  const key = createSecretAccount({
    type: "private-key",
    vaultId: "04".repeat(16),
    address: "0x0000000000000000000000000000000000000013",
    derivationPath: null,
  });
  await admitSecretAccount(database, key);
  await requestVaultDeletion(database, key.vaultId);
  assert.equal(await readPendingAccountActivation(database), null);
  sqlite.close();
});

test("an unresolved intent blocks native create before lock or flow entry", async () => {
  const sqlite = new DatabaseSync(":memory:");
  const database = sqliteAdapter(sqlite);
  await migratePublicDatabase(database);
  const watch = createWatchOnlyAccount(
    "0x0000000000000000000000000000000000000020",
  );
  await saveWatchOnlyAccount(database, watch);
  let locks = 0;
  let flowEntries = 0;
  const coordinator = new NativeAuthorityCoordinator({
    async lock() {
      locks += 1;
    },
    async reconcile() {
      return { recoverableVaultIds: [], pendingBackupVaultIds: [] };
    },
    async getStatus() {
      throw new Error("status unavailable");
    },
  });
  await assert.rejects(
    runNativeSecretAccountMutation(
      database,
      "create-or-import",
      async () => {
        flowEntries += 1;
        return { outcome: "cancelled" };
      },
      coordinator,
      () => {},
    ),
    (error) => {
      assert.ok(error instanceof PendingAccountActivationRequiredError);
      assert.equal(error.accountId, watch.id);
      return true;
    },
  );
  assert.equal(locks, 0);
  assert.equal(flowEntries, 0);
  sqlite.close();
});

test("selection waits for a pending lifecycle lock before authority settlement", async () => {
  const sqlite = new DatabaseSync(":memory:");
  const database = sqliteAdapter(sqlite);
  await migratePublicDatabase(database);
  const watch = createWatchOnlyAccount(
    "0x0000000000000000000000000000000000000030",
  );
  await saveWatchOnlyAccount(database, watch);
  const releaseLifecycleLock = deferred<void>();
  let locks = 0;
  let reconciliations = 0;
  const coordinator = new NativeAuthorityCoordinator({
    async lock() {
      locks += 1;
      if (locks === 1) await releaseLifecycleLock.promise;
    },
    async reconcile() {
      reconciliations += 1;
      return { recoverableVaultIds: [], pendingBackupVaultIds: [] };
    },
    async getStatus() {
      throw new Error("status unavailable");
    },
  });
  const lifecycleLock = coordinator.lockForLifecycle();
  await Promise.resolve();
  let settled = false;
  const selection = settlePendingAccountActivation(
    database,
    coordinator,
    async () => {
      throw new Error("first Watch must not withdraw WalletConnect");
    },
    async () => {},
  ).then((result) => {
    settled = true;
    return result;
  });
  await Promise.resolve();
  assert.equal(settled, false);
  assert.equal(reconciliations, 0);

  releaseLifecycleLock.resolve();
  await lifecycleLock;
  assert.deepEqual(await selection, {
    outcome: "settled",
    accountId: watch.id,
  });
  assert.equal(locks, 2);
  assert.equal(reconciliations, 1);
  sqlite.close();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((next) => {
    resolve = next;
  });
  return { promise, resolve };
}
