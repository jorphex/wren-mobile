import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import type { SQLiteDatabase } from "expo-sqlite";

import { createSecretAccount } from "../../domain/account";
import { admitSecretAccount } from "./secretAccounts";
import { clearPendingAccountActivation } from "./pendingAccountActivation";
import { migratePublicDatabase } from "./migrations";
import {
  isVaultBackupReminderVisible,
  listVaultBackupOrigins,
  recordVaultBackupOrigin,
} from "./vaultBackupOrigin";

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

const seedAccount = createSecretAccount({
  type: "seed",
  address: "0x0000000000000000000000000000000000000021",
  vaultId: "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6",
  derivationPath: "m/44'/60'/0'/0/0",
});

test("records origin once and keeps the first recorded provenance", async () => {
  const native = new DatabaseSync(":memory:");
  const database = sqliteAdapter(native);
  await migratePublicDatabase(database);
  await admitSecretAccount(database, seedAccount);

  assert.equal(
    await recordVaultBackupOrigin(
      database,
      seedAccount.vaultId,
      "created-seed",
    ),
    "created-seed",
  );
  // Idempotent re-recording with the same origin.
  assert.equal(
    await recordVaultBackupOrigin(
      database,
      seedAccount.vaultId,
      "created-seed",
    ),
    "created-seed",
  );
  // A later flow must not rewrite the admitted provenance.
  assert.equal(
    await recordVaultBackupOrigin(
      database,
      seedAccount.vaultId,
      "imported-mnemonic",
    ),
    "created-seed",
  );
  assert.deepEqual(await listVaultBackupOrigins(database), {
    [seedAccount.vaultId]: "created-seed",
  });
  native.close();
});

test("reminder visibility follows the origin rule and survives unknown vaults", async () => {
  const native = new DatabaseSync(":memory:");
  const database = sqliteAdapter(native);
  await migratePublicDatabase(database);
  await admitSecretAccount(database, seedAccount);

  // Unrecorded vault keeps the historical visible behavior.
  assert.equal(
    await isVaultBackupReminderVisible(
      database,
      "ffffffffffffffffffffffffffffffff",
    ),
    true,
  );
  assert.equal(
    await isVaultBackupReminderVisible(database, seedAccount.vaultId),
    true,
  );

  await recordVaultBackupOrigin(database, seedAccount.vaultId, "created-seed");
  assert.equal(
    await isVaultBackupReminderVisible(database, seedAccount.vaultId),
    true,
  );

  // The app settles the first account's activation before admitting another.
  await clearPendingAccountActivation(database, seedAccount.id);
  const imported = createSecretAccount({
    type: "seed",
    address: "0x0000000000000000000000000000000000000042",
    vaultId: "b1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d7",
    derivationPath: "m/44'/60'/0'/0/0",
  });
  await admitSecretAccount(database, imported);
  await recordVaultBackupOrigin(
    database,
    imported.vaultId,
    "imported-mnemonic",
  );
  assert.equal(
    await isVaultBackupReminderVisible(database, imported.vaultId),
    false,
  );
  native.close();
});

test("unknown origins and malformed vault ids fail closed", async () => {
  const native = new DatabaseSync(":memory:");
  const database = sqliteAdapter(native);
  await migratePublicDatabase(database);
  await admitSecretAccount(database, seedAccount);

  await assert.rejects(
    recordVaultBackupOrigin(database, seedAccount.vaultId, "seed"),
    /origin/u,
  );
  await assert.rejects(
    recordVaultBackupOrigin(database, "not-a-vault", "created-seed"),
    /vault id/u,
  );
  await assert.rejects(isVaultBackupReminderVisible(database, 42), /vault id/u);
  native.close();
});

test("vault deletion cascades the origin row", async () => {
  const native = new DatabaseSync(":memory:");
  const database = sqliteAdapter(native);
  await migratePublicDatabase(database);
  await admitSecretAccount(database, seedAccount);
  await recordVaultBackupOrigin(database, seedAccount.vaultId, "created-seed");
  assert.deepEqual(await listVaultBackupOrigins(database), {
    [seedAccount.vaultId]: "created-seed",
  });
  // Mirror the app's deletion boundary: the selected-account registry row
  // (ON DELETE RESTRICT) must be released before the vault can go.
  await database.runAsync("DELETE FROM pending_account_activation", {});
  await database.runAsync(
    "UPDATE account_settings SET selected_account_id = NULL WHERE singleton = 1",
    {},
  );
  await database.runAsync("DELETE FROM vaults WHERE id = $vaultId", {
    $vaultId: seedAccount.vaultId,
  });
  assert.deepEqual(await listVaultBackupOrigins(database), {});
  native.close();
});

test("migration rejects malformed, shadowed, and triggered origin storage", async () => {
  const malformed = new DatabaseSync(":memory:");
  const malformedDatabase = sqliteAdapter(malformed);
  await migratePublicDatabase(malformedDatabase);
  malformed.exec(`
    PRAGMA foreign_keys = OFF;
    DROP TABLE vault_backup_origin;
    CREATE TABLE vault_backup_origin (
      vault_id TEXT,
      origin TEXT,
      FOREIGN KEY (vault_id) REFERENCES vaults(id) ON DELETE CASCADE
    );
    PRAGMA foreign_keys = ON;
  `);
  await assert.rejects(
    migratePublicDatabase(malformedDatabase),
    /origin schema/u,
  );
  malformed.close();

  const shadowed = new DatabaseSync(":memory:");
  const shadowedDatabase = sqliteAdapter(shadowed);
  await migratePublicDatabase(shadowedDatabase);
  shadowed.exec(
    "CREATE TEMP TABLE vault_backup_origin (vault_id TEXT, origin TEXT);",
  );
  await assert.rejects(
    migratePublicDatabase(shadowedDatabase),
    /temporary vault backup origin/iu,
  );
  shadowed.close();

  const triggered = new DatabaseSync(":memory:");
  const triggeredDatabase = sqliteAdapter(triggered);
  await migratePublicDatabase(triggeredDatabase);
  triggered.exec(`
    CREATE TRIGGER vault_backup_origin_spoof
    AFTER INSERT ON vault_backup_origin
    BEGIN
      DELETE FROM vault_backup_origin WHERE vault_id = NEW.vault_id;
    END;
  `);
  await assert.rejects(
    migratePublicDatabase(triggeredDatabase),
    /origin triggers/u,
  );
  triggered.close();
});
