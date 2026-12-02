import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import { createWatchOnlyAccount } from "../../domain/account";
import { migratePublicDatabase } from "./migrations";
import { listAccountProfiles, saveAccountLabel } from "./accountProfiles";
import {
  removeWatchOnlyAccount,
  saveWatchOnlyAccount,
} from "./watchOnlyAccounts";
import { sqliteAdapter as adapter } from "./testing/sqliteAdapter";

test("stores labels outside account authority and cascades them on removal", async () => {
  const native = new DatabaseSync(":memory:");
  const database = adapter(native);
  await migratePublicDatabase(database);
  const account = createWatchOnlyAccount(
    "0x0000000000000000000000000000000000000001",
  );
  await saveWatchOnlyAccount(database, account, "  Treasury   watch  ");
  assert.equal(
    (await listAccountProfiles(database)).get(account.id)?.label,
    "Treasury watch",
  );

  await saveAccountLabel(database, account.id, "Cold treasury");
  assert.equal(
    (await listAccountProfiles(database)).get(account.id)?.label,
    "Cold treasury",
  );
  assert.equal(
    (await removeWatchOnlyAccount(database, account)).outcome,
    "removed",
  );
  assert.equal((await listAccountProfiles(database)).size, 0);
  native.close();
});
