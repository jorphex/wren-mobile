import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  WalletConnectRequestJournal,
  type AsyncStringKeyValueStore,
  type WalletConnectRequestIdentity,
} from "./requestJournal";

const topicA = "a".repeat(64);
const topicB = "b".repeat(64);
const fingerprintA = "1".repeat(64);
const fingerprintB = "2".repeat(64);

class MemoryStore implements AsyncStringKeyValueStore {
  readonly values = new Map<string, string>();
  failReads = false;
  failWrites = false;
  writes = 0;

  async getItem(key: string) {
    if (this.failReads) throw new Error("read failure");
    return this.values.get(key) ?? null;
  }

  async setItem(key: string, value: string) {
    this.writes += 1;
    if (this.failWrites) throw new Error("write failure");
    this.values.set(key, value);
  }

  async removeItem(key: string) {
    this.values.delete(key);
  }
}

function request(
  id: number,
  topic = topicA,
  fingerprint = fingerprintA,
  expiresAt = 10_000,
): WalletConnectRequestIdentity {
  return { topic, id, fingerprint, expiresAt };
}

function response(id: number) {
  return { jsonrpc: "2.0" as const, id, result: `0x${"11".repeat(65)}` };
}

function journal(store: MemoryStore, now: () => number = () => 100) {
  return new WalletConnectRequestJournal({ storage: store, nowSeconds: now });
}

describe("WalletConnectRequestJournal", () => {
  test("persists reviewing before returning new and treats a reload as indeterminate", async () => {
    const store = new MemoryStore();
    assert.deepEqual(await journal(store).claim(request(7)), { state: "new" });

    assert.deepEqual(await journal(store).claim(request(7)), {
      state: "indeterminate",
    });
  });

  test("replays a validated terminal response after reload", async () => {
    const store = new MemoryStore();
    const first = journal(store);
    assert.deepEqual(await first.claim(request(8)), { state: "new" });
    assert.deepEqual(await first.recordTerminal(request(8), response(8)), {
      state: "recorded",
    });

    assert.deepEqual(await journal(store).claim(request(8)), {
      state: "terminal",
      response: response(8),
    });
    assert.deepEqual(await journal(store).listPendingSettlements(), [
      { ...request(8), expiresAt: 1_000, response: response(8) },
    ]);
  });

  test("allows only one settlement lease, retries after failure, then persists settled", async () => {
    const store = new MemoryStore();
    const first = journal(store);
    await first.claim(request(9));
    await first.recordTerminal(request(9), response(9));

    const lease = await first.beginSettlement(request(9));
    assert.ok(lease);
    assert.equal(await first.beginSettlement(request(9)), undefined);
    assert.equal(await lease.settle(false), false);

    const retry = await first.beginSettlement(request(9));
    assert.ok(retry);
    assert.equal(await retry.settle(true), true);
    assert.deepEqual(await journal(store).claim(request(9)), {
      state: "settled",
    });
  });

  test("keeps terminal state when the durable settlement write fails", async () => {
    const store = new MemoryStore();
    const first = journal(store);
    await first.claim(request(10));
    await first.recordTerminal(request(10), response(10));
    const lease = await first.beginSettlement(request(10));
    assert.ok(lease);

    store.failWrites = true;
    assert.equal(await lease.settle(true), false);
    store.failWrites = false;

    assert.deepEqual(await journal(store).claim(request(10)), {
      state: "terminal",
      response: response(10),
    });
  });

  test("fails closed on corrupt or unavailable storage without overwriting it", async () => {
    const corrupt = new MemoryStore();
    corrupt.values.set("wren.walletconnect.request-journal.v1", "not json");
    assert.deepEqual(await journal(corrupt).claim(request(11)), {
      state: "unavailable",
    });
    assert.equal(corrupt.writes, 0);
    assert.equal(
      corrupt.values.get("wren.walletconnect.request-journal.v1"),
      "not json",
    );

    const failing = new MemoryStore();
    failing.failReads = true;
    assert.deepEqual(await journal(failing).claim(request(12)), {
      state: "unavailable",
    });
    assert.equal(failing.writes, 0);
  });

  test("enforces bounds, prunes at 15 minutes, and clears a topic durably", async () => {
    const store = new MemoryStore();
    let now = 100;
    const bounded = new WalletConnectRequestJournal({
      storage: store,
      maximumEntries: 2,
      maximumEntriesPerTopic: 1,
      nowSeconds: () => now,
    });
    assert.deepEqual(await bounded.claim(request(1, topicA)), { state: "new" });
    assert.deepEqual(await bounded.claim(request(2, topicA)), {
      state: "capacity",
    });
    assert.deepEqual(await bounded.claim(request(3, topicB)), { state: "new" });

    const persisted = store.values.get("wren.walletconnect.request-journal.v1");
    assert.ok(persisted);
    assert.equal(JSON.parse(persisted).entries[0].expiresAt, 100 + 15 * 60);

    now += 15 * 60;
    assert.deepEqual(
      await bounded.claim(request(2, topicA, fingerprintA, now + 1)),
      {
        state: "new",
      },
    );
    assert.deepEqual(await bounded.clearTopic(topicA), { state: "cleared" });
    assert.deepEqual(
      await journal(store, () => now).claim(
        request(2, topicA, fingerprintB, now + 1),
      ),
      { state: "new" },
    );
  });

  test("rejects identity conflicts and malformed or oversized response values", async () => {
    const store = new MemoryStore();
    const first = journal(store);
    await first.claim(request(13));
    assert.deepEqual(await first.claim(request(13, topicA, fingerprintB)), {
      state: "conflict",
    });
    assert.deepEqual(await first.recordTerminal(request(13), { id: 13 }), {
      state: "invalid-response",
    });
    assert.deepEqual(
      await first.recordTerminal(request(13), {
        jsonrpc: "2.0",
        id: 13,
        result: "x".repeat(16 * 1_024),
      }),
      { state: "invalid-response" },
    );
  });
});
