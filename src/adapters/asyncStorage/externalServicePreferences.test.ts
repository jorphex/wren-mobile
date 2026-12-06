import assert from "node:assert/strict";
import { test } from "node:test";

import { createExternalServicePreferences } from "./externalServicePreferences";

test("an unsuccessful pause stays in force until the user can save it", async () => {
  let persisted: string | null = null;
  let fail = true;
  const storage = {
    async getItem() {
      return persisted;
    },
    async setItem(_key: string, value: string) {
      if (fail) throw new Error("Storage is busy");
      persisted = value;
    },
  };
  const preferences = createExternalServicePreferences(storage);
  await preferences.load();
  const { prices, earn } = preferences.getSnapshot();
  assert.ok(prices && earn);

  const pause = preferences.set("prices", false);
  assert.equal(prices.aborted, true);
  await pause;
  assert.equal(preferences.getSnapshot().phase, "save-error");
  assert.equal(preferences.getSnapshot().prices, undefined);
  assert.equal(preferences.getSnapshot().earn, earn);

  fail = false;
  await preferences.retrySave();
  const reopened = createExternalServicePreferences(storage);
  await reopened.load();
  assert.equal(reopened.getSnapshot().prices, undefined);
  assert.ok(reopened.getSnapshot().earn);
});

test("unsupported or unreadable saved preferences keep optional traffic paused", async () => {
  let corrupt = false;
  const preferences = createExternalServicePreferences({
    async getItem() {
      if (!corrupt) throw new Error("Storage is unavailable");
      return '{"enabled":true,"prices":true,"earn":"false"}';
    },
    async setItem() {},
  });
  await preferences.load();
  assert.equal(preferences.getSnapshot().phase, "read-error");
  assert.equal(preferences.getSnapshot().prices, undefined);
  assert.equal(preferences.getSnapshot().earn, undefined);

  corrupt = true;
  const reload = preferences.load();
  assert.equal(preferences.getSnapshot().prices, undefined);
  await reload;
  assert.equal(preferences.getSnapshot().preferences?.enabled, false);
  assert.equal(preferences.getSnapshot().prices, undefined);
  assert.equal(preferences.getSnapshot().earn, undefined);
});

test("enabling one service while paused grants only that service and disabling the last pauses all", async () => {
  let persisted: string | null = JSON.stringify({
    enabled: false,
    prices: true,
    earn: true,
  });
  const preferences = createExternalServicePreferences({
    async getItem() {
      return persisted;
    },
    async setItem(_key: string, value: string) {
      persisted = value;
    },
  });
  await preferences.load();
  assert.equal(preferences.getSnapshot().prices, undefined);
  assert.equal(preferences.getSnapshot().earn, undefined);

  await preferences.set("prices", true);
  assert.deepEqual(preferences.getSnapshot().preferences, {
    enabled: true,
    prices: true,
    earn: false,
  });
  assert.ok(preferences.getSnapshot().prices);
  assert.equal(preferences.getSnapshot().earn, undefined);

  await preferences.set("prices", false);
  assert.deepEqual(preferences.getSnapshot().preferences, {
    enabled: false,
    prices: false,
    earn: false,
  });
  assert.equal(preferences.getSnapshot().prices, undefined);
  assert.equal(preferences.getSnapshot().earn, undefined);

  await preferences.set("enabled", true);
  assert.deepEqual(preferences.getSnapshot().preferences, {
    enabled: true,
    prices: true,
    earn: true,
  });
  assert.ok(preferences.getSnapshot().prices);
  assert.ok(preferences.getSnapshot().earn);

  await preferences.set("enabled", false);
  assert.deepEqual(preferences.getSnapshot().preferences, {
    enabled: false,
    prices: false,
    earn: false,
  });
  assert.equal(preferences.getSnapshot().prices, undefined);
  assert.equal(preferences.getSnapshot().earn, undefined);
});
