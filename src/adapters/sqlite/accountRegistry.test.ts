import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, test } from "node:test";

import type { SQLiteDatabase } from "expo-sqlite";

import {
  createSecretAccount,
  createWatchOnlyAccount,
  type WatchOnlyAccount,
} from "../../domain/account";
import {
  readAccountRegistry,
  readAccountRegistryInTransaction,
  reselectBeforeRemovalInTransaction,
  selectFirstAccountIfUnsetInTransaction,
  setSelectedAccount,
  setSelectedAccountIfCurrent,
} from "./accountRegistry";
import { migratePublicDatabase } from "./migrations";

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

async function insertWatch(
  database: SQLiteDatabase,
  account: WatchOnlyAccount,
  createdAt: number,
) {
  await database.runAsync(
    `INSERT INTO accounts (id, type, address, created_at)
     VALUES ($id, 'watch', $address, $createdAt)`,
    {
      $id: account.id,
      $address: account.address,
      $createdAt: createdAt,
    },
  );
}

describe("SQLite account registry", () => {
  test("returns a frozen empty registry with a NULL selection", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);

    const registry = await readAccountRegistry(adapter);

    assert.ok(Object.isFrozen(registry));
    assert.ok(Object.isFrozen(registry.accounts));
    assert.deepEqual(registry, { accounts: [], selected: null });
    database.close();
  });

  test("selects the first admission and returns watch-first live accounts", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    const secret = createSecretAccount({
      type: "seed",
      address: "0x0000000000000000000000000000000000000011",
      vaultId: "11111111111111111111111111111111",
      derivationPath: "m/44'/60'/0'/0/0",
    });
    const watch = createWatchOnlyAccount(
      "0x0000000000000000000000000000000000000012",
    );

    await adapter.withExclusiveTransactionAsync(async (transaction) => {
      await insertWatch(transaction, watch, 20);
      assert.equal(
        await selectFirstAccountIfUnsetInTransaction(transaction, watch.id),
        true,
      );
    });
    await adapter.withExclusiveTransactionAsync(async (transaction) => {
      await transaction.runAsync(
        "INSERT INTO vaults (id, kind, created_at) VALUES ($id, 'seed', 1)",
        { $id: secret.vaultId },
      );
      await transaction.runAsync(
        `INSERT INTO accounts
           (id, type, address, vault_id, derivation_path, created_at)
         VALUES ($id, 'seed', $address, $vaultId, $path, 1)`,
        {
          $id: secret.id,
          $address: secret.address,
          $vaultId: secret.vaultId,
          $path: secret.derivationPath,
        },
      );
      assert.equal(
        await selectFirstAccountIfUnsetInTransaction(transaction, secret.id),
        false,
      );
    });

    const registry = await readAccountRegistry(adapter);
    assert.deepEqual(
      registry.accounts.map((account) => account.id),
      [watch.id, secret.id],
    );
    assert.equal(registry.selected?.id, watch.id);
    database.close();
  });

  test("sets only a live admitted account and rejects pending or missing targets", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    const watch = createWatchOnlyAccount(
      "0x0000000000000000000000000000000000000021",
    );
    const pending = createSecretAccount({
      type: "private-key",
      address: "0x0000000000000000000000000000000000000022",
      vaultId: "22222222222222222222222222222222",
      derivationPath: null,
    });
    await adapter.withExclusiveTransactionAsync(async (transaction) => {
      await insertWatch(transaction, watch, 1);
      await selectFirstAccountIfUnsetInTransaction(transaction, watch.id);
      await transaction.runAsync(
        `INSERT INTO vaults
           (id, kind, created_at, deletion_requested_at)
         VALUES ($id, 'private-key', 2, 3)`,
        { $id: pending.vaultId },
      );
      await transaction.runAsync(
        `INSERT INTO accounts
           (id, type, address, vault_id, derivation_path, created_at)
         VALUES ($id, 'private-key', $address, $vaultId, NULL, 2)`,
        {
          $id: pending.id,
          $address: pending.address,
          $vaultId: pending.vaultId,
        },
      );
    });

    await setSelectedAccount(adapter, watch.id);
    await assert.rejects(() => setSelectedAccount(adapter, pending.id));
    await assert.rejects(() =>
      setSelectedAccount(
        adapter,
        "watch:0x0000000000000000000000000000000000000099",
      ),
    );
    assert.equal((await readAccountRegistry(adapter)).selected?.id, watch.id);
    database.close();
  });

  test("compare-and-sets selection without letting stale authority win", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    const first = createWatchOnlyAccount(
      "0x0000000000000000000000000000000000000023",
    );
    const second = createWatchOnlyAccount(
      "0x0000000000000000000000000000000000000024",
    );
    await adapter.withExclusiveTransactionAsync(async (transaction) => {
      await insertWatch(transaction, first, 1);
      await selectFirstAccountIfUnsetInTransaction(transaction, first.id);
      await insertWatch(transaction, second, 2);
    });

    await assert.rejects(() =>
      setSelectedAccountIfCurrent(adapter, second.id, first.id),
    );
    assert.equal((await readAccountRegistry(adapter)).selected?.id, first.id);
    await setSelectedAccountIfCurrent(adapter, first.id, second.id);
    assert.equal((await readAccountRegistry(adapter)).selected?.id, second.id);
    database.close();
  });

  test("fails closed when an unset selection conflicts with live accounts", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    const first = createWatchOnlyAccount(
      "0x0000000000000000000000000000000000000031",
    );
    const second = createWatchOnlyAccount(
      "0x0000000000000000000000000000000000000032",
    );
    await insertWatch(adapter, first, 1);
    await insertWatch(adapter, second, 2);

    await assert.rejects(() =>
      adapter.withExclusiveTransactionAsync(async (transaction) => {
        await selectFirstAccountIfUnsetInTransaction(transaction, second.id);
      }),
    );
    assert.equal(
      database.prepare("SELECT selected_account_id FROM account_settings").get()
        ?.selected_account_id,
      null,
    );
    database.close();
  });

  test("rejects a selected account whose vault is deletion-pending", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    const secret = createSecretAccount({
      type: "private-key",
      address: "0x0000000000000000000000000000000000000033",
      vaultId: "33333333333333333333333333333333",
      derivationPath: null,
    });
    await adapter.withExclusiveTransactionAsync(async (transaction) => {
      await transaction.runAsync(
        `INSERT INTO vaults
           (id, kind, created_at, deletion_requested_at)
         VALUES ($id, 'private-key', 1, 2)`,
        { $id: secret.vaultId },
      );
      await transaction.runAsync(
        `INSERT INTO accounts
           (id, type, address, vault_id, derivation_path, created_at)
         VALUES ($id, 'private-key', $address, $vaultId, NULL, 1)`,
        {
          $id: secret.id,
          $address: secret.address,
          $vaultId: secret.vaultId,
        },
      );
      await transaction.runAsync(
        `UPDATE account_settings
         SET selected_account_id = $id
         WHERE singleton = 1`,
        { $id: secret.id },
      );
    });

    await assert.rejects(() => readAccountRegistry(adapter), /live/u);
    database.close();
  });

  test("reselects deterministically before account removal and supports the final account", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    const first = createWatchOnlyAccount(
      "0x0000000000000000000000000000000000000041",
    );
    const second = createWatchOnlyAccount(
      "0x0000000000000000000000000000000000000042",
    );
    await adapter.withExclusiveTransactionAsync(async (transaction) => {
      await insertWatch(transaction, first, 1);
      await selectFirstAccountIfUnsetInTransaction(transaction, first.id);
      await insertWatch(transaction, second, 2);
    });

    await adapter.withExclusiveTransactionAsync(async (transaction) => {
      const replacement = await reselectBeforeRemovalInTransaction(
        transaction,
        { excludeAccountIds: [first.id] },
      );
      assert.equal(replacement?.id, second.id);
      await transaction.runAsync("DELETE FROM accounts WHERE id = $id", {
        $id: first.id,
      });
      assert.equal(
        (await readAccountRegistryInTransaction(transaction)).selected?.id,
        second.id,
      );
    });

    await adapter.withExclusiveTransactionAsync(async (transaction) => {
      const replacement = await reselectBeforeRemovalInTransaction(
        transaction,
        { excludeAccountIds: [second.id] },
      );
      assert.equal(replacement, null);
      await transaction.runAsync("DELETE FROM accounts WHERE id = $id", {
        $id: second.id,
      });
      assert.deepEqual(await readAccountRegistryInTransaction(transaction), {
        accounts: [],
        selected: null,
      });
    });
    database.close();
  });

  test("reselects by vault and rolls back authority when removal aborts", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    const watch = createWatchOnlyAccount(
      "0x0000000000000000000000000000000000000051",
    );
    const secret = createSecretAccount({
      type: "private-key",
      address: "0x0000000000000000000000000000000000000052",
      vaultId: "55555555555555555555555555555555",
      derivationPath: null,
    });
    await adapter.withExclusiveTransactionAsync(async (transaction) => {
      await insertWatch(transaction, watch, 1);
      await selectFirstAccountIfUnsetInTransaction(transaction, watch.id);
      await transaction.runAsync(
        "INSERT INTO vaults (id, kind, created_at) VALUES ($id, 'private-key', 2)",
        { $id: secret.vaultId },
      );
      await transaction.runAsync(
        `INSERT INTO accounts
           (id, type, address, vault_id, derivation_path, created_at)
         VALUES ($id, 'private-key', $address, $vaultId, NULL, 2)`,
        {
          $id: secret.id,
          $address: secret.address,
          $vaultId: secret.vaultId,
        },
      );
    });
    await setSelectedAccount(adapter, secret.id);

    await assert.rejects(() =>
      adapter.withExclusiveTransactionAsync(async (transaction) => {
        assert.equal(
          (
            await reselectBeforeRemovalInTransaction(transaction, {
              excludeVaultId: secret.vaultId,
            })
          )?.id,
          watch.id,
        );
        throw new Error("native withdrawal failed");
      }),
    );
    assert.equal((await readAccountRegistry(adapter)).selected?.id, secret.id);

    await adapter.withExclusiveTransactionAsync(async (transaction) => {
      const replacement = await reselectBeforeRemovalInTransaction(
        transaction,
        { excludeVaultId: secret.vaultId },
      );
      assert.equal(replacement?.id, watch.id);
      await transaction.runAsync(
        `UPDATE vaults SET deletion_requested_at = 3
         WHERE id = $vaultId`,
        { $vaultId: secret.vaultId },
      );
    });
    assert.equal((await readAccountRegistry(adapter)).selected?.id, watch.id);
    database.close();
  });
});
