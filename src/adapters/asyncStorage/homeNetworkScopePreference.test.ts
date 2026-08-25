import assert from "node:assert/strict";
import { test } from "node:test";

import {
  HOME_NETWORK_SCOPE_STORAGE_KEY,
  readWalletNetworkScopePreference,
  writeWalletNetworkScopePreference,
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
  assert.equal(await readWalletNetworkScopePreference(storage), "all");

  storage.values.set(HOME_NETWORK_SCOPE_STORAGE_KEY, "ethereum");
  assert.equal(await readWalletNetworkScopePreference(storage), "all");

  storage.failReads = true;
  assert.equal(await readWalletNetworkScopePreference(storage), "all");
});

test("the last explicit All or network scope is restored without expanding authority", async () => {
  const storage = new MemoryStorage();
  assert.equal(
    await writeWalletNetworkScopePreference(storage, "eip155:8453"),
    true,
  );
  assert.equal(await readWalletNetworkScopePreference(storage), "eip155:8453");
  assert.equal(await writeWalletNetworkScopePreference(storage, "all"), true);
  assert.equal(await readWalletNetworkScopePreference(storage), "all");

  storage.failWrites = true;
  assert.equal(
    await writeWalletNetworkScopePreference(storage, "eip155:1"),
    false,
  );
  assert.equal(storage.values.get(HOME_NETWORK_SCOPE_STORAGE_KEY), "all");
});
