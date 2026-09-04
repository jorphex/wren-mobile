import assert from "node:assert/strict";
import test from "node:test";

import {
  VAULT_BACKUP_ORIGINS,
  backupReminderVisible,
  revalidateVaultBackupOrigin,
} from "./vaultBackupOrigin";

test("vault backup origins are a closed set", () => {
  assert.deepEqual([...VAULT_BACKUP_ORIGINS].sort(), [
    "created-key",
    "created-seed",
    "imported-key",
    "imported-keystore",
    "imported-mnemonic",
  ]);
  assert.equal(
    VAULT_BACKUP_ORIGINS.includes("created-seed"),
    true,
    "created-seed must be a known origin",
  );
});

test("revalidation accepts every known origin and rejects the rest", () => {
  for (const origin of VAULT_BACKUP_ORIGINS) {
    assert.equal(revalidateVaultBackupOrigin(origin), origin);
  }
  for (const candidate of ["", "seed", "created", "created-seed ", 3, null]) {
    assert.throws(() => revalidateVaultBackupOrigin(candidate));
  }
});

test("reminder is visible only for created seeds and unknown legacy vaults", () => {
  assert.equal(backupReminderVisible("created-seed"), true);
  assert.equal(backupReminderVisible(undefined), true);
  assert.equal(backupReminderVisible("imported-mnemonic"), false);
  assert.equal(backupReminderVisible("imported-key"), false);
  assert.equal(backupReminderVisible("imported-keystore"), false);
  assert.equal(backupReminderVisible("created-key"), false);
});
