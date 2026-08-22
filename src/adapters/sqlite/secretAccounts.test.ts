import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, test } from "node:test";

import type { SQLiteDatabase } from "expo-sqlite";

import { createSecretAccount } from "../../domain/account";
import { migratePublicDatabase } from "./migrations";
import * as secretAccountStore from "./secretAccounts";
import {
  admitSecretAccount,
  decodeSecretAccountRow,
  finalizeVaultDeletion,
  listAdmittedSigners,
  listManagedVaultAccounts,
  listManagedVaults,
  listPendingVaultDeletions,
  listSecretAccounts,
  removeSeedDerivedSigner,
  readAdmittedSignerByAddressInTransaction,
  requestVaultDeletion,
} from "./secretAccounts";

const vaultId = "0123456789abcdef0123456789abcdef";
const address = "0x000000000000000000000000000000000000dEaD";
const id = `local:${vaultId}:${address.toLowerCase()}`;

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
      operation: (database: SQLiteDatabase) => Promise<void>,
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

function settlePersistedActivation(
  database: DatabaseSync,
  accountId: string,
): void {
  database
    .prepare(
      "UPDATE account_settings SET selected_account_id = ? WHERE singleton = 1",
    )
    .run(accountId);
  database
    .prepare(
      "DELETE FROM pending_account_activation WHERE singleton = 1 AND account_id = ?",
    )
    .run(accountId);
}

describe("persisted secret accounts", () => {
  test("revalidates public vault metadata read from SQLite", () => {
    assert.deepEqual(
      decodeSecretAccountRow({
        id,
        type: "seed",
        address,
        vault_id: vaultId,
        derivation_path: "m/44'/60'/0'/0/0",
        registry_vault_id: vaultId,
        registry_kind: "seed",
      }),
      {
        id,
        type: "seed",
        address,
        vaultId,
        derivationPath: "m/44'/60'/0'/0/0",
      },
    );
  });

  test("rejects missing vaults, invalid kinds, paths, and identities", () => {
    const base = {
      id,
      type: "seed",
      address,
      vault_id: vaultId,
      derivation_path: "m/44'/60'/0'/0/0",
      registry_vault_id: vaultId,
      registry_kind: "seed",
    };
    assert.throws(() => decodeSecretAccountRow({ ...base, vault_id: null }));
    assert.throws(() => decodeSecretAccountRow({ ...base, type: "watch" }));
    assert.throws(() =>
      decodeSecretAccountRow({ ...base, derivation_path: "../0" }),
    );
    assert.throws(() => decodeSecretAccountRow({ ...base, id: "local:wrong" }));
    assert.throws(() =>
      decodeSecretAccountRow({ ...base, registry_kind: "private-key" }),
    );
  });

  test("reads one admitted signer by exact address with a bounded transaction query", async () => {
    const calls: Readonly<{ sql: string; parameters: unknown }>[] = [];
    const transaction = {
      async getAllAsync(sql: string, parameters: unknown) {
        calls.push({ sql, parameters });
        return [
          {
            id,
            type: "seed",
            address,
            vault_id: vaultId,
            derivation_path: "m/44'/60'/0'/0/0",
            registry_vault_id: vaultId,
            registry_kind: "seed",
          },
        ];
      },
    } as unknown as SQLiteDatabase;

    assert.deepEqual(
      await readAdmittedSignerByAddressInTransaction(transaction, address),
      createSecretAccount({
        type: "seed",
        address,
        vaultId,
        derivationPath: "m/44'/60'/0'/0/0",
      }),
    );
    assert.match(calls[0]?.sql ?? "", /LIMIT 2/);
    assert.match(calls[0]?.sql ?? "", /deletion_requested_at IS NULL/);
    assert.deepEqual(calls[0]?.parameters, { $address: address });
    await assert.rejects(() =>
      readAdmittedSignerByAddressInTransaction(
        transaction,
        address.toLowerCase(),
      ),
    );
    const duplicate = {
      async getAllAsync() {
        return [calls[0], calls[0]];
      },
    } as unknown as SQLiteDatabase;
    await assert.rejects(() =>
      readAdmittedSignerByAddressInTransaction(duplicate, address),
    );
  });

  test("admits a vault and account in one exclusive transaction", async () => {
    const account = createSecretAccount({
      type: "seed",
      address,
      vaultId,
      derivationPath: "m/44'/60'/0'/0/0",
    });
    const sqlite = new DatabaseSync(":memory:");
    const database = sqliteAdapter(sqlite);
    await migratePublicDatabase(database);
    await admitSecretAccount(database, account);
    assert.deepEqual(await listAdmittedSigners(database), [account]);
    assert.equal(
      sqlite
        .prepare(
          "SELECT selected_account_id FROM account_settings WHERE singleton = 1",
        )
        .get()?.selected_account_id,
      account.id,
    );
    sqlite.close();
  });

  test("fails closed on conflicting admission and corrupt vault inventory", async () => {
    const account = createSecretAccount({
      type: "seed",
      address,
      vaultId,
      derivationPath: "m/44'/60'/0'/0/0",
    });
    const conflictingTransaction = {
      async runAsync() {},
      async getFirstAsync() {
        return null;
      },
    } as unknown as SQLiteDatabase;
    const conflictingDatabase = {
      async withExclusiveTransactionAsync(
        operation: (database: SQLiteDatabase) => Promise<void>,
      ) {
        await operation(conflictingTransaction);
      },
    } as unknown as SQLiteDatabase;
    await assert.rejects(() =>
      admitSecretAccount(conflictingDatabase, account),
    );

    const corruptInventory = {
      async getAllAsync() {
        return [{ id: vaultId, kind: "watch" }];
      },
    } as unknown as SQLiteDatabase;
    await assert.rejects(() => listAdmittedSigners(corruptInventory));
  });

  test("represents a zero-signer vault as managed without granting signer authority", async () => {
    const sqlite = new DatabaseSync(":memory:");
    const database = sqliteAdapter(sqlite);
    await migratePublicDatabase(database);
    sqlite
      .prepare("INSERT INTO vaults (id, kind, created_at) VALUES (?, ?, ?)")
      .run(vaultId, "seed", Date.now());

    assert.deepEqual(await listAdmittedSigners(database), []);
    assert.deepEqual(await listSecretAccounts(database), []);
    assert.deepEqual(await listManagedVaults(database), [
      { vaultId, type: "seed", deletionRequestedAt: null },
    ]);
    assert.deepEqual(await listManagedVaultAccounts(database, vaultId), []);
    sqlite.close();
  });

  test("reads exact managed-vault accounts in deterministic order while active or pending", async () => {
    const sqlite = new DatabaseSync(":memory:");
    const database = sqliteAdapter(sqlite);
    await migratePublicDatabase(database);
    const first = createSecretAccount({
      type: "seed",
      address,
      vaultId,
      derivationPath: "m/44'/60'/0'/0/1",
    });
    const second = createSecretAccount({
      type: "seed",
      address: "0x0000000000000000000000000000000000000001",
      vaultId,
      derivationPath: "m/44'/60'/0'/0/0",
    });
    await admitSecretAccount(database, first);
    settlePersistedActivation(sqlite, first.id);
    await admitSecretAccount(database, second);

    const active = await listManagedVaultAccounts(database, vaultId);
    assert.deepEqual(active, [second, first]);
    assert.equal(Object.isFrozen(active), true);
    assert.equal(Object.isFrozen(active[0]), true);

    await requestVaultDeletion(database, vaultId);
    assert.deepEqual(await listManagedVaultAccounts(database, vaultId), [
      second,
      first,
    ]);
    await assert.rejects(() =>
      listManagedVaultAccounts(database, "not-a-vault"),
    );
    await assert.rejects(() =>
      listManagedVaultAccounts(database, "fedcba9876543210fedcba9876543210"),
    );
    sqlite.close();
  });

  test("fails closed for a managed-vault account registry mismatch", async () => {
    const sqlite = new DatabaseSync(":memory:");
    const database = sqliteAdapter(sqlite);
    await migratePublicDatabase(database);
    sqlite.exec("PRAGMA foreign_keys = OFF;");
    sqlite.exec(`
      INSERT INTO vaults (id, kind, created_at)
      VALUES ('${vaultId}', 'seed', 1);
      INSERT INTO accounts
        (id, type, address, vault_id, derivation_path, created_at)
      VALUES (
        'local:${vaultId}:0x0000000000000000000000000000000000000001',
        'private-key',
        '0x0000000000000000000000000000000000000001',
        '${vaultId}',
        NULL,
        1
      );
      PRAGMA foreign_keys = ON;
    `);

    await assert.rejects(() => listManagedVaultAccounts(database, vaultId));
    sqlite.close();
  });

  test("executes idempotent and multi-account seed admission atomically", async () => {
    const sqlite = new DatabaseSync(":memory:");
    const database = sqliteAdapter(sqlite);
    await migratePublicDatabase(database);
    const first = createSecretAccount({
      type: "seed",
      address,
      vaultId,
      derivationPath: "m/44'/60'/0'/0/0",
    });
    const second = createSecretAccount({
      type: "seed",
      address: "0x0000000000000000000000000000000000000001",
      vaultId,
      derivationPath: "m/44'/60'/0'/0/1",
    });

    await admitSecretAccount(database, first);
    await admitSecretAccount(database, first);
    settlePersistedActivation(sqlite, first.id);
    await admitSecretAccount(database, second);
    assert.equal(
      sqlite.prepare("SELECT count(*) AS count FROM vaults").get()?.count,
      1,
    );
    assert.equal(
      sqlite.prepare("SELECT count(*) AS count FROM accounts").get()?.count,
      2,
    );
    const admitted = await listAdmittedSigners(database);
    assert.deepEqual(admitted, [first, second]);
    assert.equal(Object.isFrozen(admitted), true);
    assert.equal(Object.isFrozen(admitted[0]), true);

    const conflictingKind = createSecretAccount({
      type: "private-key",
      address: "0x0000000000000000000000000000000000000002",
      vaultId,
      derivationPath: null,
    });
    await assert.rejects(() => admitSecretAccount(database, conflictingKind));
    assert.equal(
      sqlite.prepare("SELECT count(*) AS count FROM accounts").get()?.count,
      2,
    );

    const duplicateAddressFromAnotherVault = createSecretAccount({
      type: "seed",
      address,
      vaultId: "fedcba9876543210fedcba9876543210",
      derivationPath: "m/44'/60'/0'/0/0",
    });
    await assert.rejects(() =>
      admitSecretAccount(database, duplicateAddressFromAnotherVault),
    );
    assert.equal(
      sqlite.prepare("SELECT count(*) AS count FROM vaults").get()?.count,
      1,
    );
    sqlite.close();
  });

  test("rolls back a seed admission that reuses an admitted derivation path", async () => {
    const sqlite = new DatabaseSync(":memory:");
    const database = sqliteAdapter(sqlite);
    await migratePublicDatabase(database);
    const first = createSecretAccount({
      type: "seed",
      address,
      vaultId,
      derivationPath: "m/44'/60'/0'/0/0",
    });
    const conflicting = createSecretAccount({
      type: "seed",
      address: "0x0000000000000000000000000000000000000001",
      vaultId,
      derivationPath: first.derivationPath,
    });

    await admitSecretAccount(database, first);
    await assert.rejects(() => admitSecretAccount(database, conflicting));

    assert.equal(
      sqlite.prepare("SELECT count(*) AS count FROM accounts").get()?.count,
      1,
    );
    assert.deepEqual(await listAdmittedSigners(database), [first]);
    sqlite.close();
  });

  test("rolls back a second signer for a private-key vault", async () => {
    const sqlite = new DatabaseSync(":memory:");
    const database = sqliteAdapter(sqlite);
    await migratePublicDatabase(database);
    const first = createSecretAccount({
      type: "private-key",
      address,
      vaultId,
      derivationPath: null,
    });
    const conflicting = createSecretAccount({
      type: "private-key",
      address: "0x0000000000000000000000000000000000000001",
      vaultId,
      derivationPath: null,
    });

    await admitSecretAccount(database, first);
    await assert.rejects(() => admitSecretAccount(database, conflicting));

    assert.equal(
      sqlite.prepare("SELECT count(*) AS count FROM accounts").get()?.count,
      1,
    );
    assert.deepEqual(await listAdmittedSigners(database), [first]);
    sqlite.close();
  });

  test("removes one exact seed signer but preserves the final signer and vault", async () => {
    const sqlite = new DatabaseSync(":memory:");
    const database = sqliteAdapter(sqlite);
    await migratePublicDatabase(database);
    const first = createSecretAccount({
      type: "seed",
      address,
      vaultId,
      derivationPath: "m/44'/60'/0'/0/0",
    });
    const second = createSecretAccount({
      type: "seed",
      address: "0x0000000000000000000000000000000000000001",
      vaultId,
      derivationPath: "m/44'/60'/0'/0/1",
    });
    await admitSecretAccount(database, first);
    settlePersistedActivation(sqlite, first.id);
    await admitSecretAccount(database, second);

    await assert.rejects(() =>
      removeSeedDerivedSigner(
        database,
        createSecretAccount({
          type: "seed",
          address,
          vaultId,
          derivationPath: "m/44'/60'/0'/0/8",
        }),
      ),
    );
    assert.deepEqual(await removeSeedDerivedSigner(database, first), {
      outcome: "removed",
    });
    assert.deepEqual(await listAdmittedSigners(database), [second]);
    assert.deepEqual(await listManagedVaults(database), [
      { vaultId, type: "seed", deletionRequestedAt: null },
    ]);
    await assert.rejects(() => removeSeedDerivedSigner(database, second));
    assert.deepEqual(await removeSeedDerivedSigner(database, first), {
      outcome: "already-removed",
    });
    await assert.rejects(() =>
      removeSeedDerivedSigner(
        database,
        createSecretAccount({
          type: "private-key",
          address: "0x0000000000000000000000000000000000000002",
          vaultId: "fedcba9876543210fedcba9876543210",
          derivationPath: null,
        }),
      ),
    );
    sqlite.close();
  });

  test("makes deletion intent irrevocable before native deletion and finalizes only pending state", async () => {
    const sqlite = new DatabaseSync(":memory:");
    const database = sqliteAdapter(sqlite);
    await migratePublicDatabase(database);
    const first = createSecretAccount({
      type: "seed",
      address,
      vaultId,
      derivationPath: "m/44'/60'/0'/0/0",
    });
    const second = createSecretAccount({
      type: "seed",
      address: "0x0000000000000000000000000000000000000001",
      vaultId,
      derivationPath: "m/44'/60'/0'/0/1",
    });
    await admitSecretAccount(database, first);
    settlePersistedActivation(sqlite, first.id);
    await admitSecretAccount(database, second);

    await assert.rejects(() => finalizeVaultDeletion(database, vaultId));
    const requested = await requestVaultDeletion(database, vaultId);
    assert.equal(requested.outcome, "requested");
    assert.ok(requested.vault.deletionRequestedAt);
    assert.deepEqual(await listAdmittedSigners(database), []);
    assert.deepEqual(await listSecretAccounts(database), []);
    assert.deepEqual(await listManagedVaults(database), [requested.vault]);
    assert.deepEqual(await listPendingVaultDeletions(database), [
      requested.vault,
    ]);
    assert.deepEqual(await requestVaultDeletion(database, vaultId), {
      outcome: "already-requested",
      vault: requested.vault,
    });
    await assert.rejects(() => removeSeedDerivedSigner(database, first));
    await assert.rejects(() => admitSecretAccount(database, first));
    assert.equal("cancelVaultDeletion" in secretAccountStore, false);

    assert.deepEqual(await finalizeVaultDeletion(database, vaultId), {
      outcome: "deleted",
    });
    assert.deepEqual(await listManagedVaults(database), []);
    assert.deepEqual(await listPendingVaultDeletions(database), []);
    assert.deepEqual(await finalizeVaultDeletion(database, vaultId), {
      outcome: "already-deleted",
    });
    sqlite.close();
  });

  test("rejects malformed and missing vault deletion requests", async () => {
    const sqlite = new DatabaseSync(":memory:");
    const database = sqliteAdapter(sqlite);
    await migratePublicDatabase(database);

    await assert.rejects(() => requestVaultDeletion(database, "not-a-vault"));
    await assert.rejects(() => requestVaultDeletion(database, vaultId));
    await assert.rejects(() => finalizeVaultDeletion(database, "not-a-vault"));
    sqlite.close();
  });
});
