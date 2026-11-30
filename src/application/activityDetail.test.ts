import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { keccak256, Transaction, Wallet } from "ethers";

import { computeRpcConfigFingerprint } from "../adapters/rpc/router";
import type { TransactionOperation } from "../adapters/sqlite/transactionOperations";
import { createEvmChain, type EvmChainConfig } from "../domain/chain";
import {
  createTransactionActivity,
  type TransactionActivitySource,
} from "../domain/transactionActivity";
import type { SQLiteDatabase } from "expo-sqlite";
import type { PublicTransactionActivity } from "./transactionActivity";
import { ACTIVITY_MONITORING_WINDOW_MS } from "./activityTimeline";
import {
  ActivityDetailInterruptedError,
  createActivityDetailObserver,
  PRIVATE_ACTIVITY_DETAIL_SNAPSHOT,
  readActivityDetail,
  type ActivityDetailReadDependencies,
  type ActivityDetailSnapshot,
} from "./activityDetail";
import { beginWalletConnectSubmission } from "./walletConnectSubmissionProgress";

const database = {} as SQLiteDatabase;
const wallet = new Wallet(
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
);
const target = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
const operationId = `txop:${"76".repeat(16)}` as `txop:${string}`;
const configFingerprint = `0x${"22".repeat(32)}` as const;

function chain(url = "https://rpc.example.test/"): EvmChainConfig {
  return createEvmChain({
    id: "eip155:1",
    name: "Ethereum",
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    explorer: "https://etherscan.io",
    rpcEndpoints: [{ id: "primary", url, enabled: true }],
    source: "builtin",
    enabled: true,
    testnet: false,
  });
}

function operation(
  state: TransactionOperation["state"] = "submitted",
): TransactionOperation {
  const unsignedTransaction = Transaction.from({
    type: 2,
    chainId: 1,
    nonce: 7,
    to: target,
    value: 4n,
    gasLimit: 21_000n,
    maxFeePerGas: 2_000_000_000n,
    maxPriorityFeePerGas: 1_000_000_000n,
    data: "0x",
    accessList: [],
  }).unsignedSerialized as `0x02${string}`;
  const unsigned = state === "reviewing" || state === "interrupted";
  const signed = Transaction.from(unsignedTransaction);
  signed.signature = wallet.signingKey.sign(signed.unsignedHash);
  return Object.freeze({
    operationId,
    profile: "native-transfer-type2-v1",
    chainId: "eip155:1",
    configFingerprint,
    preflightFingerprint: `0x${"33".repeat(32)}`,
    signerId: `local:${"ab".repeat(16)}:${wallet.address.toLowerCase()}`,
    signerAddress: wallet.address,
    unsignedTransaction,
    state,
    rawTransaction: unsigned ? null : (signed.serialized as `0x02${string}`),
    hash: unsigned ? null : (keccak256(signed.serialized) as `0x${string}`),
    createdAt: 100,
    updatedAt: 101,
  });
}

function source(value: TransactionOperation): TransactionActivitySource {
  return {
    operationId: value.operationId,
    profile: value.profile,
    chainId: value.chainId,
    signerAddress: value.signerAddress,
    state: value.state,
    rawTransaction: value.rawTransaction,
    transactionHash: value.hash,
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
  };
}

function publicView(
  value: TransactionOperation,
  freshness: PublicTransactionActivity["freshness"] = "fresh",
  currentChain = chain(),
): PublicTransactionActivity {
  const activity = createTransactionActivity(source(value));
  assert.ok(activity);
  const receipt = Object.freeze({
    transactionHash: activity.transactionHash,
    blockHash: `0x${"44".repeat(32)}` as `0x${string}`,
    blockNumber: "0x64" as `0x${string}`,
    status: 1 as const,
  });
  return Object.freeze({
    activity: Object.freeze({
      ...activity,
      status: "confirmed" as const,
      confirmations: 1n,
      receipt,
    }),
    operationConfigFingerprint: value.configFingerprint,
    observedConfigFingerprint:
      freshness === "durable-only"
        ? null
        : (computeRpcConfigFingerprint({
            chainId: currentChain.id,
            endpoints: currentChain.rpcEndpoints,
          }) as `0x${string}`),
    freshness,
  });
}

function submittedPublicView(
  value: TransactionOperation,
  currentChain = chain(),
): PublicTransactionActivity {
  const activity = createTransactionActivity(source(value));
  assert.ok(activity);
  return Object.freeze({
    activity,
    operationConfigFingerprint: value.configFingerprint,
    observedConfigFingerprint: computeRpcConfigFingerprint({
      chainId: currentChain.id,
      endpoints: currentChain.rpcEndpoints,
    }) as `0x${string}`,
    freshness: "fresh" as const,
  });
}

function dependencies(
  value: TransactionOperation | null,
  currentChain = chain(),
  refreshActivity: ActivityDetailReadDependencies["refreshActivity"] = async (
    _database,
    _operationId,
  ) => publicView(value as TransactionOperation, "fresh", currentChain),
): Partial<ActivityDetailReadDependencies> {
  return {
    readOperation: async () => value,
    readRegistry: async () => ({
      chains: [currentChain],
      selected: currentChain,
    }),
    refreshActivity,
    createReadPort: () => {
      throw new Error("test refresh owns RPC");
    },
    nowMs: () => 1_000,
  };
}

describe("activity detail reader", () => {
  test("rejects malformed identity and hides missing/reviewing operations", async () => {
    let reads = 0;
    const malformed = await readActivityDetail(database, "not-an-operation", {
      dependencies: {
        ...dependencies(operation()),
        readOperation: async () => {
          reads += 1;
          return operation();
        },
      },
    });
    assert.equal(malformed.phase, "missing");
    assert.equal(reads, 0);
    assert.equal(
      (
        await readActivityDetail(database, operationId, {
          dependencies: dependencies(null),
        })
      ).phase,
      "missing",
    );
    assert.equal(
      (
        await readActivityDetail(database, operationId, {
          dependencies: dependencies(operation("reviewing")),
        })
      ).phase,
      "missing",
    );
  });

  test("shows interrupted facts locally and receipt evidence separately", async () => {
    const interrupted = await readActivityDetail(database, operationId, {
      dependencies: dependencies(operation("interrupted")),
    });
    assert.equal(interrupted.phase, "ready");
    assert.equal(interrupted.detail.status, "interrupted");
    assert.equal(interrupted.detail.freshness, "local");
    assert.equal(interrupted.detail.local.transactionHash, null);

    const value = operation();
    const fresh = await readActivityDetail(database, operationId, {
      dependencies: dependencies(value, chain(), async () => publicView(value)),
    });
    assert.equal(fresh.phase, "ready");
    assert.equal(fresh.detail.receipt?.blockNumber, "0x64");
    assert.equal(fresh.detail.receipt?.confirmations, 1n);
    assert.equal(fresh.detail.chain.explorer, "https://etherscan.io/");
    assert.equal("rawTransaction" in fresh.detail.local, false);
  });

  test("retains receipt only as stale evidence for exact current config", async () => {
    const value = operation();
    const current = chain();
    const fresh = publicView(value, "fresh", current);
    const snapshots: ActivityDetailSnapshot[] = [];
    let cycle = 0;
    let passedPrevious: PublicTransactionActivity | undefined;
    const observer = createActivityDetailObserver({
      database,
      operationId,
      publish: (next) => snapshots.push(next),
      dependencies: dependencies(
        value,
        current,
        async (_database, _id, _ports, options) => {
          cycle += 1;
          if (cycle === 1) return fresh;
          passedPrevious = options?.previous;
          throw new Error("configured RPC unavailable");
        },
      ),
    });
    observer.start();
    await new Promise((resolve) => setImmediate(resolve));
    await observer.refresh();
    const stale = snapshots.at(-1);
    assert.equal(stale?.phase, "stale");
    assert.equal(stale?.detail?.receipt?.status, 1);
    assert.equal(passedPrevious, fresh);
    observer.stop();

    const drifted = await readActivityDetail(database, operationId, {
      dependencies: dependencies(
        value,
        chain("https://new-rpc.example.test/"),
        async () => {
          throw new Error("configured RPC unavailable");
        },
      ),
    });
    assert.equal(drifted.phase, "ready");
    assert.equal(drifted.detail.freshness, "durable-only");

    const forged = await readActivityDetail(database, operationId, {
      dependencies: dependencies(value, current, async () => {
        throw new Error("configured RPC unavailable");
      }),
    });
    assert.equal(forged.phase, "ready");
    assert.equal(forged.detail.freshness, "durable-only");
    assert.equal(forged.detail.receipt, null);
  });

  test("keeps local facts when a historical chain is deleted", async () => {
    const value = operation();
    const unavailable = await readActivityDetail(database, operationId, {
      dependencies: {
        ...dependencies(value),
        readRegistry: async () => ({ chains: [], selected: chain() }),
      },
    });
    assert.equal(unavailable.phase, "ready");
    assert.equal(unavailable.detail.chain.id, "eip155:1");
    assert.equal(unavailable.detail.chain.name, "eip155:1");
    assert.equal(unavailable.detail.chain.availability, "not-configured");
    assert.equal(unavailable.detail.freshness, "durable-only");
    assert.equal(unavailable.detail.receipt, null);

    const registryUnavailable = await readActivityDetail(
      database,
      operationId,
      {
        dependencies: {
          ...dependencies(value),
          readRegistry: async () => {
            throw new Error("registry unavailable");
          },
        },
      },
    );
    assert.equal(registryUnavailable.phase, "ready");
    assert.equal(registryUnavailable.detail.chain.availability, "unavailable");
    assert.equal(registryUnavailable.detail.freshness, "durable-only");
    assert.equal(registryUnavailable.detail.receipt, null);
  });

  test("labels a configured but disabled chain without attempting RPC", async () => {
    const value = operation();
    const disabled = Object.freeze({ ...chain(), enabled: false });
    let refreshes = 0;
    const result = await readActivityDetail(database, operationId, {
      dependencies: {
        ...dependencies(value, disabled),
        refreshActivity: async () => {
          refreshes += 1;
          return publicView(value, "fresh", disabled);
        },
      },
    });
    assert.equal(result.phase, "ready");
    assert.equal(result.detail.chain.availability, "disabled");
    assert.equal(result.detail.freshness, "durable-only");
    assert.equal(result.detail.receipt, null);
    assert.equal(refreshes, 0);
  });

  test("never retains stale receipt after authority changes during a refresh", async () => {
    const value = operation();
    const current = chain();
    const fresh = publicView(value, "fresh", current);
    let deleted = false;
    let attempts = 0;
    const snapshots: ActivityDetailSnapshot[] = [];
    const observer = createActivityDetailObserver({
      database,
      operationId,
      publish: (next) => snapshots.push(next),
      dependencies: {
        ...dependencies(value, current),
        readRegistry: async () =>
          deleted
            ? { chains: [], selected: current }
            : { chains: [current], selected: current },
        refreshActivity: async () => {
          attempts += 1;
          if (attempts === 1) return fresh;
          deleted = true;
          throw new Error("configured RPC unavailable");
        },
      },
    });
    observer.start();
    await new Promise((resolve) => setImmediate(resolve));
    await observer.refresh();
    const result = snapshots.at(-1);
    assert.equal(result?.phase, "ready");
    assert.equal(result?.detail?.chain.availability, "not-configured");
    assert.equal(result?.detail?.freshness, "durable-only");
    assert.equal(result?.detail?.receipt, null);
    observer.stop();
  });

  test("drops stale receipt when the operation changes between refresh and final reread", async () => {
    const value = operation();
    const current = chain();
    const fresh = publicView(value, "fresh", current);
    const changed = Object.freeze({
      ...value,
      configFingerprint: `0x${"66".repeat(32)}` as `0x${string}`,
      updatedAt: 200,
    });
    let mutate = false;
    let attempts = 0;
    const snapshots: ActivityDetailSnapshot[] = [];
    const observer = createActivityDetailObserver({
      database,
      operationId,
      publish: (next) => snapshots.push(next),
      dependencies: {
        ...dependencies(value, current),
        readOperation: async () => (mutate ? changed : value),
        refreshActivity: async () => {
          attempts += 1;
          if (attempts > 1) mutate = true;
          return fresh;
        },
      },
    });
    observer.start();
    await new Promise((resolve) => setImmediate(resolve));
    await observer.refresh();
    const result = snapshots.at(-1);
    assert.equal(result?.phase, "ready");
    assert.equal(result?.detail?.freshness, "durable-only");
    assert.equal(result?.detail?.receipt, null);
    assert.equal(result?.detail?.local.updatedAt, 200);
    observer.stop();
  });

  test("uses the Activity monitoring boundary and rereads final local authority", async () => {
    const value = operation();
    let refreshes = 0;
    const stopped = await readActivityDetail(database, operationId, {
      dependencies: {
        ...dependencies(value),
        nowMs: () => value.createdAt + ACTIVITY_MONITORING_WINDOW_MS,
        refreshActivity: async () => {
          refreshes += 1;
          return publicView(value);
        },
      },
    });
    assert.equal(stopped.phase, "ready");
    assert.equal(stopped.detail.status, "monitoring-stopped");
    assert.equal(refreshes, 0);

    const transitioned = Object.freeze({ ...value, updatedAt: 200 });
    let reads = 0;
    const result = await readActivityDetail(database, operationId, {
      dependencies: {
        ...dependencies(value, chain(), async () => publicView(value)),
        readOperation: async () => {
          reads += 1;
          return reads === 1 ? value : transitioned;
        },
      },
    });
    assert.equal(result.phase, "ready");
    assert.equal(result.detail.local.updatedAt, 200);
  });

  test("aborts reads and fences late observer results after withdrawal", async () => {
    const controller = new AbortController();
    let resolveRead: ((value: TransactionOperation | null) => void) | undefined;
    const pending = new Promise<TransactionOperation | null>((resolve) => {
      resolveRead = resolve;
    });
    const read = readActivityDetail(database, operationId, {
      signal: controller.signal,
      dependencies: {
        ...dependencies(operation()),
        readOperation: async () => pending,
      },
    });
    controller.abort();
    resolveRead?.(operation());
    await assert.rejects(read, ActivityDetailInterruptedError);

    const published: ActivityDetailSnapshot[] = [];
    const observer = createActivityDetailObserver({
      database,
      operationId,
      publish: (next) => published.push(next),
      dependencies: {
        ...dependencies(operation()),
        readOperation: async () => pending,
      },
    });
    observer.start();
    observer.stop();
    resolveRead?.(operation());
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(published.at(-1), PRIVATE_ACTIVITY_DETAIL_SNAPSHOT);
  });

  test("foreground restart begins a fresh detail cycle after cancellation settles", async () => {
    const value = operation();
    let releaseFirst: (() => void) | undefined;
    let operationReads = 0;
    const published: ActivityDetailSnapshot[] = [];
    const observer = createActivityDetailObserver({
      database,
      operationId,
      publish: (snapshot) => published.push(snapshot),
      intervalMs: 60_000,
      dependencies: {
        ...dependencies(value),
        readOperation: () => {
          operationReads += 1;
          if (operationReads > 1) return Promise.resolve(value);
          return new Promise((resolve) => {
            releaseFirst = () => resolve(value);
          });
        },
      },
    });

    observer.start();
    const cancelled = observer.refresh();
    observer.stop();
    observer.start();
    releaseFirst?.();
    await cancelled;
    await new Promise<void>((resolve) => setImmediate(resolve));

    assert.ok(operationReads > 1);
    assert.equal(published.at(-1)?.phase, "ready");
    observer.stop();
  });

  test("polls post-settle without overlap and stops polling on withdrawal", async () => {
    const value = operation();
    const current = chain();
    let refreshCalls = 0;
    let releaseFirst: (() => void) | undefined;
    const published: ActivityDetailSnapshot[] = [];
    const firstRefresh = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const observer = createActivityDetailObserver({
      database,
      operationId,
      publish: (snapshot) => published.push(snapshot),
      intervalMs: 1_000,
      dependencies: dependencies(value, current, async () => {
        refreshCalls += 1;
        if (refreshCalls === 1) await firstRefresh;
        return refreshCalls === 1
          ? submittedPublicView(value, current)
          : publicView(value, "fresh", current);
      }),
    });
    observer.start();
    await new Promise((resolve) => setImmediate(resolve));
    const one = observer.refresh();
    const two = observer.refresh();
    assert.equal(one, two);
    assert.equal(refreshCalls, 1);
    releaseFirst?.();
    await one;
    assert.equal(published.at(-1)?.detail?.status, "submitted");
    await new Promise((resolve) => setTimeout(resolve, 1_050));
    assert.equal(refreshCalls, 2);
    assert.equal(published.at(-1)?.detail?.status, "confirmed");
    observer.stop();
    const stoppedAt = refreshCalls;
    await new Promise((resolve) => setTimeout(resolve, 1_050));
    assert.equal(refreshCalls, stoppedAt);
  });

  test("publishes durable transaction facts before a slow receipt refresh", async () => {
    const value = operation();
    const current = chain();
    let releaseRefresh: (() => void) | undefined;
    let refreshCalls = 0;
    const refreshGate = new Promise<void>((resolve) => {
      releaseRefresh = resolve;
    });
    const published: ActivityDetailSnapshot[] = [];
    const observer = createActivityDetailObserver({
      database,
      operationId,
      publish: (snapshot) => published.push(snapshot),
      intervalMs: 60_000,
      dependencies: dependencies(value, current, async () => {
        refreshCalls += 1;
        await refreshGate;
        return publicView(value, "fresh", current);
      }),
    });

    observer.start();
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(refreshCalls, 1);
    assert.equal(published.at(-1)?.phase, "ready");
    assert.equal(published.at(-1)?.detail?.status, "submitted");
    assert.equal(published.at(-1)?.detail?.freshness, "durable-only");

    releaseRefresh?.();
    await observer.refresh();
    assert.equal(published.at(-1)?.detail?.status, "confirmed");
    observer.stop();
  });

  for (const [outboxState, expectedStatus] of [
    ["submitted", "submitted"],
    ["submission-uncertain", "uncertain"],
    ["signed", "signed"],
  ] as const) {
    test(`replaces live WalletConnect progress with a fresh ${outboxState} row`, async () => {
      let current = operation("signed");
      const currentChain = chain();
      const published: ActivityDetailSnapshot[] = [];
      const staleRead = Promise.withResolvers<void>();
      const networkRead = Promise.withResolvers<void>();
      let holdNextRead = false;
      let localReads = 0;
      let networkReads = 0;
      const finish = beginWalletConnectSubmission(operationId);
      const observer = createActivityDetailObserver({
        database,
        operationId,
        publish: (snapshot) => published.push(snapshot),
        dependencies: {
          ...dependencies(current, currentChain),
          readOperation: async () => {
            localReads += 1;
            const captured = current;
            if (holdNextRead) {
              holdNextRead = false;
              await staleRead.promise;
            }
            return captured;
          },
          refreshActivity: async () => {
            networkReads += 1;
            await networkRead.promise;
            if (outboxState === "submitted") return publicView(current);
            throw new Error("Receipt lookup unavailable");
          },
        },
      });

      let finishOther: (() => void) | undefined;
      try {
        observer.start();
        await observer.refresh();
        assert.equal(published.at(-1)?.detail?.status, "submitting");
        assert.equal(networkReads, 0);

        const readsBeforeOther = localReads;
        finishOther = beginWalletConnectSubmission(`txop:${"a8".repeat(16)}`);
        await new Promise<void>((resolve) => setImmediate(resolve));
        assert.equal(localReads, readsBeforeOther);

        holdNextRead = true;
        const staleCycle = observer.refresh();
        assert.equal(holdNextRead, false);
        current = operation(outboxState);
        finish();
        assert.equal(published.at(-1)?.detail?.status, "submitting");
        const beforeFreshRead = published.length;
        staleRead.resolve();
        await staleCycle;
        await new Promise<void>((resolve) => setImmediate(resolve));
        assert.ok(published.length > beforeFreshRead);
        assert.ok(
          published
            .slice(beforeFreshRead)
            .every((snapshot) => snapshot.detail?.status === expectedStatus),
        );
        assert.equal(networkReads, outboxState === "signed" ? 0 : 1);
        if (outboxState === "submitted") {
          const finalCycle = observer.refresh();
          networkRead.resolve();
          await finalCycle;
          assert.equal(published.at(-1)?.detail?.status, "confirmed");
        }
      } finally {
        observer.stop();
        staleRead.resolve();
        networkRead.resolve();
        finish();
        finishOther?.();
      }
    });
  }

  test("reads WalletConnect completion on refocus without publishing in the background", async () => {
    let current = operation("signed");
    const finish = beginWalletConnectSubmission(operationId);
    const published: ActivityDetailSnapshot[] = [];
    const observer = createActivityDetailObserver({
      database,
      operationId,
      publish: (snapshot) => published.push(snapshot),
      dependencies: {
        ...dependencies(current),
        readOperation: async () => current,
        refreshActivity: async () => publicView(current),
      },
    });

    try {
      observer.start();
      await observer.refresh();
      assert.equal(published.at(-1)?.detail?.status, "submitting");
      observer.stop();
      const publishedBeforeFinish = published.length;
      current = operation("submitted");
      finish();
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.equal(published.length, publishedBeforeFinish);
      observer.start();
      await observer.refresh();
      assert.equal(published.at(-1)?.detail?.status, "confirmed");
    } finally {
      observer.stop();
      finish();
    }
  });
});
