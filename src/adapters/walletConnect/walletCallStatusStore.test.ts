import assert from "node:assert/strict";
import { describe, test } from "node:test";

import type { AsyncStringKeyValueStore } from "./requestJournal";
import { WalletCallStatusStore } from "./walletCallStatusStore";
import { MAX_WALLET_CALL_INTENT_TTL_SECONDS } from "../../domain/walletCallIntent";

const now = 1_800_000_000;
const topic = "a".repeat(64);
const otherTopic = "b".repeat(64);
const account = "0xCD2a3d9F938E13CD947Ec05AbC7FE734Df8DD826";
const otherAccount = "0x000000000000000000000000000000000000dEaD";

class MemoryStore implements AsyncStringKeyValueStore {
  readonly values = new Map<string, string>();
  failWrites = false;

  async getItem(key: string): Promise<string | null> {
    return this.values.get(key) ?? null;
  }

  async setItem(key: string, value: string): Promise<void> {
    if (this.failWrites) throw new Error("storage unavailable");
    this.values.set(key, value);
  }

  async removeItem(key: string): Promise<void> {
    this.values.delete(key);
  }
}

function scope(update: Record<string, unknown> = {}) {
  return {
    topic,
    account,
    chainId: "eip155:1",
    authorityExpiresAt: now + MAX_WALLET_CALL_INTENT_TTL_SECONDS,
    ...update,
  };
}

function bytes(value: number): Uint8Array {
  return new Uint8Array(32).fill(value);
}

function createStore(
  storage = new MemoryStore(),
  randomBytes: (length: number) => Promise<Uint8Array> = async () => bytes(1),
  options: Record<string, unknown> = {},
) {
  return new WalletCallStatusStore({
    storage,
    randomBytes,
    nowSeconds: () => now,
    ...options,
  });
}

describe("WalletConnect wallet-call status store", () => {
  test("persists an unpredictable generated id before returning it and survives restart", async () => {
    const storage = new MemoryStore();
    const store = createStore(storage, async (length) => {
      assert.equal(length, 32);
      return bytes(0xab);
    });
    const admitted = await store.admit(scope(), 4);
    const id = `0x${"ab".repeat(32)}`;
    assert.deepEqual(admitted, {
      state: "admitted",
      status: {
        version: "2.0.0",
        id,
        chainId: "0x1",
        status: 100,
        atomic: false,
      },
    });
    const persisted = storage.values.get(
      "wren.walletconnect.wallet-call-status.v1",
    );
    assert.ok(persisted);
    assert.doesNotMatch(persisted, /calls|calldata|requester|capabilities/u);

    const restored = createStore(storage);
    assert.deepEqual(await restored.get(scope(), id), {
      state: "found",
      status: admitted.status,
    });
    const found = await restored.get(scope(), id);
    if (found.state === "found")
      assert.equal(Object.isFrozen(found.status), true);
  });

  test("retries a generated collision but rejects a supplied duplicate in the same topic/account", async () => {
    const storage = new MemoryStore();
    let count = 0;
    const store = createStore(storage, async () => bytes(++count));
    const first = await store.admit(scope(), 1);
    assert.equal(first.state, "admitted");
    let collisionAttempts = 0;
    const colliding = createStore(storage, async () =>
      bytes(collisionAttempts++ === 0 ? 1 : 2),
    );
    const second = await colliding.admit(scope(), 1);
    assert.equal(second.state, "admitted");
    if (first.state === "admitted" && second.state === "admitted") {
      assert.notEqual(first.status.id, second.status.id);
    }

    assert.deepEqual(
      await store.admit({ ...scope(), chainId: "eip155:10" }, 1, "app-id"),
      {
        state: "admitted",
        status: {
          version: "2.0.0",
          id: "app-id",
          chainId: "0xa",
          status: 100,
          atomic: false,
        },
      },
    );
    assert.deepEqual(await store.admit(scope(), 1, "app-id"), {
      state: "duplicate",
    });
  });

  test("counts capacity by exact topic, account, and chain", async () => {
    const store = createStore(undefined, undefined, {
      maximumEntries: 2,
      maximumEntriesPerScope: 1,
    });
    assert.equal((await store.admit(scope(), 1, "mainnet")).state, "admitted");
    assert.equal(
      (await store.admit(scope({ chainId: "eip155:10" }), 1, "optimism")).state,
      "admitted",
    );
    assert.deepEqual(await store.admit(scope(), 1, "second-mainnet"), {
      state: "capacity",
    });
  });

  test("makes cross-topic, account, and chain ids opaque", async () => {
    const store = createStore();
    const admitted = await store.admit(scope(), 1, "private-id");
    assert.equal(admitted.state, "admitted");
    for (const isolatedScope of [
      scope({ topic: otherTopic }),
      scope({ account: otherAccount }),
      scope({ chainId: "eip155:10" }),
    ]) {
      assert.deepEqual(await store.get(isolatedScope, "private-id"), {
        state: "unknown",
      });
      assert.deepEqual(await store.settle(isolatedScope, "private-id", 400), {
        state: "unknown",
      });
    }
  });

  test("only settles receipt-free offchain failures without reopening status", async () => {
    const store = createStore();
    await store.admit(scope(), 1, "batch");
    for (const receiptRequiredStatus of [200, 500, 600]) {
      await assert.rejects(
        () => store.settle(scope(), "batch", receiptRequiredStatus as never),
        /invalid-record/u,
      );
    }
    assert.deepEqual(await store.settle(scope(), "batch", 400), {
      state: "updated",
      status: {
        version: "2.0.0",
        id: "batch",
        chainId: "0x1",
        status: 400,
        atomic: false,
      },
    });
    assert.deepEqual(await store.settle(scope(), "batch", 400), {
      state: "terminal",
      status: {
        version: "2.0.0",
        id: "batch",
        chainId: "0x1",
        status: 400,
        atomic: false,
      },
    });
    await assert.rejects(
      () => store.settle(scope(), "batch", 100 as never),
      /invalid-record/u,
    );
  });

  test("retains and settles a batch after admission expiry, then prunes at 24 hours", async () => {
    let clock = now;
    const storage = new MemoryStore();
    const store = createStore(storage, async () => bytes(9), {
      nowSeconds: () => clock,
      maximumEntries: 1,
      maximumEntriesPerScope: 1,
    });
    await store.admit(scope({ authorityExpiresAt: now + 1 }), 1, "expires");
    assert.deepEqual(await store.admit(scope(), 1, "capacity"), {
      state: "capacity",
    });
    clock += 2;
    assert.deepEqual(
      await store.get(
        scope({
          authorityExpiresAt: clock + MAX_WALLET_CALL_INTENT_TTL_SECONDS,
        }),
        "expires",
      ),
      {
        state: "found",
        status: {
          version: "2.0.0",
          id: "expires",
          chainId: "0x1",
          status: 100,
          atomic: false,
        },
      },
    );
    assert.equal(
      (
        await store.settle(
          scope({ authorityExpiresAt: now + 1 }),
          "expires",
          400,
        )
      ).state,
      "updated",
    );
    const persisted = storage.values.get(
      "wren.walletconnect.wallet-call-status.v1",
    );
    assert.match(persisted ?? "", /"expiresAt":1800086400/u);

    clock = now + 24 * 60 * 60;
    assert.equal(
      (
        await store.get(
          scope({
            authorityExpiresAt: clock + MAX_WALLET_CALL_INTENT_TTL_SECONDS,
          }),
          "expires",
        )
      ).state,
      "unknown",
    );
    assert.equal(
      (
        await store.admit(
          scope({
            authorityExpiresAt: clock + MAX_WALLET_CALL_INTENT_TTL_SECONDS,
          }),
          1,
          "next",
        )
      ).state,
      "admitted",
    );
  });

  test("fails closed on malformed, unavailable, and byte-capped storage", async () => {
    const malformed = new MemoryStore();
    malformed.values.set(
      "wren.walletconnect.wallet-call-status.v1",
      JSON.stringify({ version: 1, entries: [{ rawCalldata: "0xdead" }] }),
    );
    assert.deepEqual(await createStore(malformed).get(scope(), "anything"), {
      state: "unavailable",
    });

    const corruptTimeline = new MemoryStore();
    corruptTimeline.values.set(
      "wren.walletconnect.wallet-call-status.v1",
      JSON.stringify({
        version: 1,
        entries: [
          {
            id: "corrupt",
            topic,
            account,
            chainId: "eip155:1",
            authorityExpiresAt: now + MAX_WALLET_CALL_INTENT_TTL_SECONDS + 1,
            callCount: 1,
            status: 100,
            createdAt: now,
            updatedAt: now,
            expiresAt: now + 24 * 60 * 60,
          },
        ],
      }),
    );
    assert.deepEqual(
      await createStore(corruptTimeline).get(scope(), "corrupt"),
      {
        state: "unavailable",
      },
    );

    const unavailable = new MemoryStore();
    unavailable.failWrites = true;
    assert.deepEqual(await createStore(unavailable).admit(scope(), 1), {
      state: "unavailable",
    });

    const byteCappedStorage = new MemoryStore();
    const byteCapped = createStore(byteCappedStorage, async () => bytes(4), {
      maximumBytes: 1_024,
    });
    assert.deepEqual(await byteCapped.admit(scope(), 1, "a".repeat(900)), {
      state: "unavailable",
    });
    assert.equal(byteCappedStorage.values.size, 0);
  });

  test("rejects invalid scope, id, call count, and random source without writing", async () => {
    const storage = new MemoryStore();
    const store = createStore(storage, async () => new Uint8Array(31));
    for (const invalidScope of [
      scope({ account: account.toLowerCase() }),
      scope({
        authorityExpiresAt: now + MAX_WALLET_CALL_INTENT_TTL_SECONDS + 1,
      }),
    ]) {
      assert.deepEqual(await store.admit(invalidScope, 1), {
        state: "unavailable",
      });
    }
    assert.deepEqual(await store.admit(scope(), 5, "too-many-calls"), {
      state: "unavailable",
    });
    assert.deepEqual(await store.admit(scope(), 1, "bad\ud800"), {
      state: "unavailable",
    });
    assert.deepEqual(await store.admit(scope(), 1), { state: "unavailable" });
    assert.equal(storage.values.size, 0);
  });
});
