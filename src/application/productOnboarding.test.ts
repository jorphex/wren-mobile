import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, test } from "node:test";

import { readProductState } from "../adapters/sqlite/productState";
import { migratePublicDatabase } from "../adapters/sqlite/migrations";
import {
  completeProductOnboarding,
  subscribeToProductState,
} from "./productOnboarding";
import { sqliteAdapter } from "../adapters/sqlite/testing/sqliteAdapter";

describe("product onboarding", () => {
  test("publishes only after durable completion without retaining a route", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    let notifications = 0;
    const unsubscribe = subscribeToProductState(() => {
      notifications += 1;
    });
    try {
      assert.deepEqual(
        await completeProductOnboarding(adapter, { now: () => 7 }),
        {
          onboarding: "complete",
          completedAt: 7,
        },
      );
      assert.equal(notifications, 1);
      assert.deepEqual(await readProductState(adapter), {
        onboarding: "complete",
        completedAt: 7,
      });
    } finally {
      unsubscribe();
      database.close();
    }
  });
});
