import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, test } from "node:test";

import { migratePublicDatabase } from "./migrations";
import { completePersistedOnboarding, readProductState } from "./productState";
import { sqliteAdapter } from "./testing/sqliteAdapter";

describe("persisted product state", () => {
  test("remains returning when every account is removed", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);

    assert.deepEqual(await readProductState(adapter), {
      onboarding: "fresh",
      completedAt: null,
    });
    assert.deepEqual(await completePersistedOnboarding(adapter, () => 123), {
      onboarding: "complete",
      completedAt: 123,
    });
    database.exec("DELETE FROM accounts");
    assert.deepEqual(await readProductState(adapter), {
      onboarding: "complete",
      completedAt: 123,
    });
    database.close();
  });

  test("rejects corrupt persisted rows instead of treating them as fresh", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    database.exec("PRAGMA ignore_check_constraints = ON");
    database.exec(
      "UPDATE product_state SET onboarding_state = 'complete', onboarding_completed_at = NULL",
    );
    database.exec("PRAGMA ignore_check_constraints = OFF");
    await assert.rejects(() => readProductState(adapter));
    database.close();
  });
});
