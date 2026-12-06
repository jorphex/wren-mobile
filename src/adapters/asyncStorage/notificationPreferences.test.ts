import assert from "node:assert/strict";
import { test } from "node:test";

import {
  DEFAULT_ACTIVITY_NOTIFICATION_PREFERENCES,
  MAX_ACTIVITY_NOTIFICATION_RESERVATIONS,
  anyActivityNotificationCategoryEnabled,
  createActivityNotificationPreferencesStore,
} from "./notificationPreferences";

function memoryStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    async getItem(key: string) {
      return map.get(key) ?? null;
    },
    async setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

test("activity notification preferences default off and fail closed on corrupt JSON", async () => {
  const empty = createActivityNotificationPreferencesStore(memoryStorage());
  assert.deepEqual(
    await empty.readPreferences(),
    DEFAULT_ACTIVITY_NOTIFICATION_PREFERENCES,
  );
  assert.equal(
    anyActivityNotificationCategoryEnabled(await empty.readPreferences()),
    false,
  );

  const corrupt = createActivityNotificationPreferencesStore(
    memoryStorage({
      "wren.privacy.activity-notifications.v1": "{not valid json",
    }),
  );
  assert.deepEqual(
    await corrupt.readPreferences(),
    DEFAULT_ACTIVITY_NOTIFICATION_PREFERENCES,
  );
});

test("enabling and disabling categories records opt-in timestamp and notifies subscribers", async () => {
  const store = createActivityNotificationPreferencesStore(memoryStorage());
  let notifications = 0;
  const unsubscribe = store.subscribe(() => {
    notifications += 1;
  });

  const afterEnable = await store.setCategory(
    "incomingTransfers",
    true,
    1_700_000_000_000,
  );
  assert.deepEqual(afterEnable.incomingTransfers, {
    enabled: true,
    enabledAtMs: 1_700_000_000_000,
  });
  assert.equal(afterEnable.watchAddresses.enabled, false);
  assert.equal(afterEnable.externalActivity.enabled, false);
  assert.equal(anyActivityNotificationCategoryEnabled(afterEnable), true);
  assert.equal(notifications, 1);

  const afterDisable = await store.setCategory(
    "incomingTransfers",
    false,
    1_700_000_010_000,
  );
  assert.deepEqual(afterDisable.incomingTransfers, {
    enabled: false,
    enabledAtMs: null,
  });
  assert.equal(anyActivityNotificationCategoryEnabled(afterDisable), false);
  assert.equal(notifications, 2);

  unsubscribe();
});

test("reservations deduplicate by chain, hash, and category and enforce bounded capacity", async () => {
  const store = createActivityNotificationPreferencesStore(memoryStorage());
  const hash = `0x${"a".repeat(64)}` as const;

  assert.equal(
    await store.reserve(
      "eip155:1",
      hash,
      "incomingTransfers",
      1_700_000_000_000,
    ),
    true,
  );
  assert.equal(
    await store.reserve(
      "eip155:1",
      hash,
      "incomingTransfers",
      1_700_000_001_000,
    ),
    false,
  );
  // Different category or chain is distinct.
  assert.equal(
    await store.reserve("eip155:1", hash, "watchAddresses", 1_700_000_001_000),
    true,
  );
  assert.equal(
    await store.reserve(
      "eip155:10",
      hash,
      "incomingTransfers",
      1_700_000_001_000,
    ),
    true,
  );

  // Fill past capacity to confirm oldest entries roll off without throwing.
  for (let i = 0; i < MAX_ACTIVITY_NOTIFICATION_RESERVATIONS + 5; i += 1) {
    const h = `0x${i.toString(16).padStart(64, "0")}` as `0x${string}`;
    assert.equal(
      await store.reserve(
        "eip155:1",
        h,
        "incomingTransfers",
        1_700_000_002_000 + i,
      ),
      true,
    );
  }
});
