import assert from "node:assert/strict";
import { describe, test } from "node:test";

import type { AsyncStringKeyValueStore } from "./requestJournal";
import { WalletConnectRevocationStore } from "./revocationStore";

const topic = "a".repeat(64);

class MemoryStore implements AsyncStringKeyValueStore {
  readonly values = new Map<string, string>();
  failWrites = false;

  async getItem(key: string) {
    return this.values.get(key) ?? null;
  }

  async setItem(key: string, value: string) {
    if (this.failWrites) throw new Error("write failed");
    this.values.set(key, value);
  }

  async removeItem(key: string) {
    this.values.delete(key);
  }
}

describe("WalletConnect revocation store", () => {
  test("persists denial until session removal is confirmed", async () => {
    const storage = new MemoryStore();
    const first = new WalletConnectRevocationStore(storage);
    assert.equal(await first.revoke(topic), true);
    assert.deepEqual(await new WalletConnectRevocationStore(storage).list(), [
      topic,
    ]);

    assert.equal(
      await new WalletConnectRevocationStore(storage).confirmRemoved(topic),
      true,
    );
    assert.deepEqual(
      await new WalletConnectRevocationStore(storage).list(),
      [],
    );
  });

  test("fails closed without erasing corrupt or unsuccessfully updated state", async () => {
    const storage = new MemoryStore();
    storage.values.set("wren.walletconnect.revoked-topics.v1", "corrupt");
    assert.equal(
      await new WalletConnectRevocationStore(storage).revoke(topic),
      false,
    );
    assert.equal(
      storage.values.get("wren.walletconnect.revoked-topics.v1"),
      "corrupt",
    );

    const unavailable = new MemoryStore();
    unavailable.failWrites = true;
    assert.equal(
      await new WalletConnectRevocationStore(unavailable).revoke(topic),
      false,
    );
  });
});
