import assert from "node:assert/strict";
import { test } from "node:test";

import {
  HOME_NETWORK_SCOPE_STORAGE_KEY,
  readHomeNetworkScopePreference,
  writeHomeNetworkScopePreference,
  type HomeNetworkScopeStorage,
} from "./homeNetworkScopePreference";

class MemoryStorage implements HomeNetworkScopeStorage {
  readonly values = new Map<string, string>();
  failReads = false;
  failWrites = false;

  async getItem(key: string) {
    if (this.failReads) throw new Error("read failed");
    return this.values.get(key) ?? null;
  }

  async setItem(key: string, value: string) {
    if (this.failWrites) throw new Error("write failed");
    this.values.set(key, value);
  }
}

test("a missing, corrupt, or unavailable preference defaults to All networks", async () => {
  const storage = new MemoryStorage();
  assert.equal(await readHomeNetworkScopePreference(storage), "all");

  storage.values.set(HOME_NETWORK_SCOPE_STORAGE_KEY, "ethereum");
  assert.equal(await readHomeNetworkScopePreference(storage), "all");

  storage.failReads = true;
  assert.equal(await readHomeNetworkScopePreference(storage), "all");
});

test("the last explicit All or Home scope is restored without expanding authority", async () => {
  const storage = new MemoryStorage();
  assert.equal(await writeHomeNetworkScopePreference(storage, "home"), true);
  assert.equal(await readHomeNetworkScopePreference(storage), "home");
  assert.equal(await writeHomeNetworkScopePreference(storage, "all"), true);
  assert.equal(await readHomeNetworkScopePreference(storage), "all");

  storage.failWrites = true;
  assert.equal(await writeHomeNetworkScopePreference(storage, "home"), false);
  assert.equal(storage.values.get(HOME_NETWORK_SCOPE_STORAGE_KEY), "all");
});
