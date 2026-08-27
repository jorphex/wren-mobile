import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

import type { SQLiteDatabase } from "expo-sqlite";
import { keccak256, Transaction, Wallet } from "ethers";

import type { TransactionOperation } from "../adapters/sqlite/transactionOperations";
import {
  createTransactionActivity,
  reconcileTransactionActivity,
  type TransactionActivitySource,
} from "../domain/transactionActivity";
import type { EvmChainConfig } from "../domain/chain";
import type { RpcPort } from "../ports/rpc";
import { encodeErc20TransferCalldata } from "../domain/erc20TransferPreflight";
import type { PublicTransactionActivity } from "./transactionActivity";
import {
  ACTIVITY_IN_FLIGHT_REFRESH_INTERVAL_MS,
  ACTIVITY_MONITORING_WINDOW_MS,
  ACTIVITY_REFRESH_INTERVAL_MS,
  createActivityTimelineObserver,
  MAX_ACTIVITY_REFRESH_CONCURRENCY,
  MAX_ACTIVITY_REFRESH_ENTRIES,
  MAX_ACTIVITY_TIMELINE_ENTRIES,
  PRIVATE_ACTIVITY_TIMELINE_SNAPSHOT,
  readActivityTimeline,
  scopeActivityTimelineToAccount,
  type ActivityTimelineEntry,
  type ActivityTimelineReadDependencies,
  type ActivityTimelineSnapshot,
} from "./activityTimeline";

const database = {} as SQLiteDatabase;
const wallet = new Wallet(
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
);
const target = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
const erc20Recipient = "0x1111111111111111111111111111111111111111";
const configFingerprint = `0x${"11".repeat(32)}` as const;
const preflightFingerprint = `0x${"22".repeat(32)}` as const;

test("Activity timeline scope includes only the selected account", () => {
  const selected = wallet.address;
  const other = target;
  const entries = Object.freeze([
    {
      kind: "walletconnect-request",
      operationId: `wcevt:${"01".repeat(16)}`,
      chainId: "eip155:1",
      accountAddress: selected,
      methodClass: "personal-sign",
      status: "approved",
      createdAt: 1,
      updatedAt: 1,
      freshness: "local",
    },
    {
      kind: "incoming-erc20",
      operationId: `inc20:${"02".repeat(16)}`,
      chainId: "eip155:1",
      accountAddress: other,
      contractAddress: selected,
      amountBaseUnits: 1n,
      transactionHash: `0x${"03".repeat(32)}`,
      blockNumber: 1n,
      blockHash: `0x${"04".repeat(32)}`,
      createdAt: 2,
      updatedAt: 2,
      status: "confirmed",
      freshness: "local",
    },
  ]) as readonly ActivityTimelineEntry[];
  const scoped = scopeActivityTimelineToAccount(
    {
      phase: "ready",
      entries,
      refreshedAtMs: 3,
      truncated: false,
    },
    selected.toLowerCase(),
  );

  assert.deepEqual(
    scoped.entries.map((entry) => entry.operationId),
    [entries[0]?.operationId],
  );
  assert.equal(scoped.phase, "ready");
  assert.equal(scoped.refreshedAtMs, 3);
});

function operation(
  index: number,
  state: TransactionOperation["state"] = "submitted",
  createdAt = 100,
): TransactionOperation {
  const unsignedTransaction = Transaction.from({
    type: 2,
    chainId: 1,
    nonce: index,
    to: target,
    value: BigInt(index + 1),
    gasLimit: 21_000n,
    maxFeePerGas: 2_000_000_000n,
    maxPriorityFeePerGas: 1_000_000_000n,
    data: "0x",
    accessList: [],
  }).unsignedSerialized as `0x02${string}`;
  let rawTransaction: `0x02${string}` | null = null;
  let hash: `0x${string}` | null = null;
  if (state !== "reviewing" && state !== "interrupted") {
    const signed = Transaction.from(unsignedTransaction);
    signed.signature = wallet.signingKey.sign(signed.unsignedHash);
    rawTransaction = signed.serialized as `0x02${string}`;
    hash = keccak256(rawTransaction) as `0x${string}`;
  }
  return Object.freeze({
    operationId: `txop:${index.toString(16).padStart(32, "0")}`,
    profile: "native-transfer-type2-v1",
    chainId: "eip155:1",
    configFingerprint,
    preflightFingerprint,
    signerId: `local:${"ab".repeat(16)}:${wallet.address.toLowerCase()}`,
    signerAddress: wallet.address,
    unsignedTransaction,
    state,
    rawTransaction,
    hash,
    createdAt,
    updatedAt: createdAt + 1,
  });
}

function erc20Operation(
  index: number,
  state: TransactionOperation["state"] = "submitted",
  createdAt = 100,
  transfer: Readonly<{ recipient: string; amount: bigint }> = {
    recipient: erc20Recipient,
    amount: BigInt(index + 1),
  },
): TransactionOperation {
  const unsignedTransaction = Transaction.from({
    type: 2,
    chainId: 1,
    nonce: index,
    to: target,
    value: 0n,
    gasLimit: 65_000n,
    maxFeePerGas: 2_000_000_000n,
    maxPriorityFeePerGas: 1_000_000_000n,
    data: encodeErc20TransferCalldata(transfer),
    accessList: [],
  }).unsignedSerialized as `0x02${string}`;
  let rawTransaction: `0x02${string}` | null = null;
  let hash: `0x${string}` | null = null;
  if (state !== "reviewing" && state !== "interrupted") {
    const signed = Transaction.from(unsignedTransaction);
    signed.signature = wallet.signingKey.sign(signed.unsignedHash);
    rawTransaction = signed.serialized as `0x02${string}`;
    hash = keccak256(rawTransaction) as `0x${string}`;
  }
  return Object.freeze({
    operationId: `txop:${index.toString(16).padStart(32, "0")}`,
    profile: "erc20-transfer-type2-v1",
    chainId: "eip155:1",
    configFingerprint,
    preflightFingerprint,
    signerId: `local:${"ab".repeat(16)}:${wallet.address.toLowerCase()}`,
    signerAddress: wallet.address,
    unsignedTransaction,
    state,
    rawTransaction,
    hash,
    createdAt,
    updatedAt: createdAt + 1,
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
  status: "submitted" | "confirmed" | "failed" = "submitted",
  freshness: PublicTransactionActivity["freshness"] = "fresh",
): PublicTransactionActivity {
  const base = createTransactionActivity(source(value));
  assert.ok(base);
  const receipt =
    status === "confirmed" || status === "failed"
      ? Object.freeze({
          transactionHash: base.transactionHash,
          blockHash: `0x${"33".repeat(32)}` as `0x${string}`,
          blockNumber: "0x64" as `0x${string}`,
          status: status === "confirmed" ? (1 as const) : (0 as const),
        })
      : null;
  return Object.freeze({
    activity: Object.freeze({
      ...base,
      status,
      confirmations: receipt ? 1n : null,
      receipt,
    }),
    operationConfigFingerprint: configFingerprint,
    observedConfigFingerprint:
      freshness === "durable-only" ? null : configFingerprint,
    freshness,
  });
}

function dependencies(
  operations: readonly TransactionOperation[],
  refreshActivity: ActivityTimelineReadDependencies["refreshActivity"] = async (
    _database,
    operationId,
  ) => {
    const current = operations.find(
      (candidate) => candidate.operationId === operationId,
    );
    assert.ok(current);
    return publicView(current);
  },
  nowMs = 1_000,
): Partial<ActivityTimelineReadDependencies> {
  return {
    listOperations: async () => operations,
    refreshActivity,
    createReadPort: (() => {
      throw new Error("The injected observer owns RPC in this test");
    }) as (chain: EvmChainConfig) => RpcPort,
    nowMs: () => nowMs,
  };
}

describe("production activity timeline", () => {
  test("polls in-flight transactions faster than settled Activity", () => {
    assert.ok(
      ACTIVITY_IN_FLIGHT_REFRESH_INTERVAL_MS < ACTIVITY_REFRESH_INTERVAL_MS,
    );
  });
  test("shows interrupted review as local-only and never invents a transaction hash", async () => {
    const interrupted = operation(1, "interrupted");
    const result = await readActivityTimeline(database, {
      dependencies: dependencies([interrupted]),
    });
    assert.equal(result.snapshot.phase, "ready");
    assert.deepEqual(result.snapshot.entries[0], {
      kind: "native-transfer",
      operationId: interrupted.operationId,
      chainId: "eip155:1",
      from: wallet.address,
      to: target,
      valueBaseUnits: 2n,
      nonce: 1n,
      transactionHash: null,
      createdAt: 100,
      updatedAt: 101,
      recordedSubmissionAt: null,
      status: "interrupted",
      confirmations: null,
      networkSubmission: "none",
      freshness: "local",
      reorged: false,
    });
  });

  test("projects immutable ERC-20 contract, recipient, and base-unit amount facts", async () => {
    const transfer = erc20Operation(71);
    const result = await readActivityTimeline(database, {
      dependencies: dependencies([transfer]),
    });
    const entry = result.snapshot.entries[0];
    assert.ok(entry);
    assert.equal(entry.kind, "erc20-transfer");
    if (entry.kind !== "erc20-transfer") return;
    assert.deepEqual(entry.token, {
      contractAddress: target,
      recipient: erc20Recipient,
      amountBaseUnits: 72n,
    });
    assert.equal("to" in entry, false);
    assert.equal("valueBaseUnits" in entry, false);
    assert.equal(entry.status, "submitted");
    assert.equal(entry.transactionHash, transfer.hash);
  });

  test("projects an interrupted ERC-20 review as exact unsigned local facts", async () => {
    const interrupted = erc20Operation(72, "interrupted");
    const result = await readActivityTimeline(database, {
      dependencies: dependencies([interrupted]),
    });
    const entry = result.snapshot.entries[0];
    assert.ok(entry);
    assert.equal(entry.kind, "erc20-transfer");
    if (entry.kind !== "erc20-transfer") return;
    assert.deepEqual(entry.token, {
      contractAddress: target,
      recipient: erc20Recipient,
      amountBaseUnits: 73n,
    });
    assert.equal(entry.status, "interrupted");
    assert.equal(entry.transactionHash, null);
    assert.equal(entry.freshness, "local");
  });

  test("rejects malformed interrupted ERC-20 calldata rather than misprojecting it", async () => {
    const transfer = erc20Operation(73, "interrupted");
    const malformed = Transaction.from({
      type: 2,
      chainId: 1,
      nonce: 73,
      to: target,
      value: 0n,
      gasLimit: 65_000n,
      maxFeePerGas: 2_000_000_000n,
      maxPriorityFeePerGas: 1_000_000_000n,
      data: "0xa9059cbb",
      accessList: [],
    }).unsignedSerialized as `0x02${string}`;
    await assert.rejects(
      readActivityTimeline(database, {
        dependencies: dependencies([
          Object.freeze({ ...transfer, unsignedTransaction: malformed }),
        ]),
      }),
      /calldata-invalid/u,
    );
  });

  test("rejects signed ERC-20 bytes whose recipient and amount diverge from the reviewed unsigned transaction", async () => {
    const reviewed = erc20Operation(74);
    const differentSignedTransfer = erc20Operation(74, "submitted", 100, {
      recipient: "0x2222222222222222222222222222222222222222",
      amount: 999n,
    });
    await assert.rejects(
      readActivityTimeline(database, {
        dependencies: dependencies([
          Object.freeze({
            ...reviewed,
            rawTransaction: differentSignedTransfer.rawTransaction,
            hash: differentSignedTransfer.hash,
          }),
        ]),
      }),
      /ERC-20 signed activity no longer matches/u,
    );
  });

  test("keeps a confirmed ERC-20 projection fresh when reconciliation advances its evidence time", async () => {
    const transfer = erc20Operation(75);
    const current = publicView(transfer).activity;
    const confirmed = reconcileTransactionActivity(current, {
      receipt: {
        transactionHash: current.transactionHash,
        blockHash: `0x${"44".repeat(32)}`,
        blockNumber: "0x64",
        status: "0x1",
      },
      receiptBlock: {
        hash: `0x${"44".repeat(32)}`,
        number: "0x64",
      },
      latestBlock: {
        hash: `0x${"55".repeat(32)}`,
        number: "0x65",
      },
      transaction: null,
      observedAt: current.updatedAt + 1,
    });
    const result = await readActivityTimeline(database, {
      dependencies: dependencies([transfer], async () =>
        Object.freeze({
          activity: confirmed,
          operationConfigFingerprint: configFingerprint,
          observedConfigFingerprint: configFingerprint,
          freshness: "fresh" as const,
        }),
      ),
    });
    const entry = result.snapshot.entries[0];
    assert.ok(entry);
    assert.equal(result.snapshot.phase, "ready");
    assert.equal(entry.kind, "erc20-transfer");
    if (entry.kind !== "erc20-transfer") return;
    assert.equal(entry.status, "confirmed");
    assert.equal(entry.updatedAt, transfer.updatedAt + 1);
    assert.equal(entry.token.recipient, erc20Recipient);
    assert.equal(entry.token.amountBaseUnits, 76n);
  });

  test("does not let refreshed activity change an ERC-20 operation identity", async () => {
    const transfer = erc20Operation(76);
    const canonical = publicView(transfer);
    const mismatched = Object.freeze({
      ...canonical,
      activity: Object.freeze({
        ...canonical.activity,
        kind: "native-transfer" as const,
      }),
    });
    const result = await readActivityTimeline(database, {
      dependencies: dependencies([transfer], async () => mismatched),
    });
    const entry = result.snapshot.entries[0];
    assert.ok(entry);
    assert.equal(result.snapshot.phase, "stale");
    assert.equal(entry.kind, "erc20-transfer");
    if (entry.kind !== "erc20-transfer") return;
    assert.equal(entry.token.contractAddress, target);
    assert.equal(entry.token.recipient, erc20Recipient);
    assert.equal(entry.token.amountBaseUnits, 77n);
  });

  test("keeps ERC-20 projection independent of catalog metadata and token RPC reads", () => {
    const source = readFileSync(
      new URL("./activityTimeline.ts", import.meta.url),
      "utf8",
    );
    assert.match(source, /decodeErc20TransferCalldata/u);
    assert.match(source, /contractAddress: transaction\.to/u);
    assert.doesNotMatch(
      source,
      /erc20AssetBalance|selectedToken|symbol|decimals|price/u,
    );
  });

  test("publishes first canonical success and failure receipt status", async () => {
    const confirmed = operation(2);
    const failed = operation(3);
    const result = await readActivityTimeline(database, {
      dependencies: dependencies(
        [confirmed, failed],
        async (_database, operationId) =>
          publicView(
            operationId === confirmed.operationId ? confirmed : failed,
            operationId === confirmed.operationId ? "confirmed" : "failed",
          ),
      ),
    });
    assert.deepEqual(
      result.snapshot.entries.map(({ status }) => status).sort(),
      ["confirmed", "failed"],
    );
    assert.ok(
      result.snapshot.entries.every(
        ({ confirmations }) => confirmations === 1n,
      ),
    );
    assert.ok(
      result.snapshot.entries.every((entry) => {
        const persisted = [confirmed, failed].find(
          ({ operationId }) => operationId === entry.operationId,
        );
        return entry.recordedSubmissionAt === persisted?.updatedAt;
      }),
    );
  });

  test("stops only nonfinal monitoring at the 30-day boundary", async () => {
    const submitted = operation(4, "submitted", 100);
    let refreshCalls = 0;
    const result = await readActivityTimeline(database, {
      dependencies: dependencies(
        [submitted],
        async () => {
          refreshCalls += 1;
          return publicView(submitted);
        },
        100 + ACTIVITY_MONITORING_WINDOW_MS,
      ),
    });
    assert.equal(result.snapshot.entries[0]?.status, "monitoring-stopped");
    assert.equal(refreshCalls, 0);

    const observed = await readActivityTimeline(database, {
      dependencies: dependencies([submitted], async () =>
        publicView(submitted, "confirmed"),
      ),
    });
    let finalRefreshCalls = 0;
    const retained = await readActivityTimeline(database, {
      previous: observed.liveViews,
      dependencies: dependencies(
        [submitted],
        async () => {
          finalRefreshCalls += 1;
          return publicView(submitted, "confirmed");
        },
        100 + ACTIVITY_MONITORING_WINDOW_MS,
      ),
    });
    assert.equal(retained.snapshot.entries[0]?.status, "confirmed");
    assert.equal(finalRefreshCalls, 1);

    const issued = observed.liveViews.get(submitted.operationId);
    assert.ok(issued);
    const copied = Object.freeze({
      ...issued,
      activity: Object.freeze({ ...issued.activity }),
    });
    const rejectedCopy = await readActivityTimeline(database, {
      previous: new Map([[submitted.operationId, copied]]),
      dependencies: dependencies(
        [submitted],
        undefined,
        100 + ACTIVITY_MONITORING_WINDOW_MS,
      ),
    });
    assert.equal(
      rejectedCopy.snapshot.entries[0]?.status,
      "monitoring-stopped",
    );
  });

  test("rechecks a prior confirmation and exposes receipt disappearance as a reorg", async () => {
    const submitted = operation(5);
    const observed = await readActivityTimeline(database, {
      dependencies: dependencies([submitted], async () =>
        publicView(submitted, "confirmed"),
      ),
    });
    const confirmed = observed.liveViews.get(submitted.operationId);
    assert.ok(confirmed);
    let refreshCalls = 0;
    const result = await readActivityTimeline(database, {
      previous: observed.liveViews,
      dependencies: dependencies([submitted], async () => {
        refreshCalls += 1;
        const reorged = reconcileTransactionActivity(confirmed.activity, {
          receipt: null,
          receiptBlock: null,
          latestBlock: null,
          transaction: null,
          observedAt: confirmed.activity.updatedAt + 1,
        });
        return Object.freeze({
          activity: reorged,
          operationConfigFingerprint: configFingerprint,
          observedConfigFingerprint: configFingerprint,
          freshness: "fresh" as const,
        });
      }),
    });
    assert.equal(refreshCalls, 1);
    assert.equal(result.snapshot.entries[0]?.status, "reorged");
    assert.equal(result.snapshot.entries[0]?.reorged, true);
    assert.equal(result.snapshot.entries[0]?.confirmations, null);
  });

  test("retains a prior final result only as stale fallback when refresh fails", async () => {
    const submitted = operation(6);
    const observed = await readActivityTimeline(database, {
      dependencies: dependencies([submitted], async () =>
        publicView(submitted, "failed"),
      ),
    });
    const previous = observed.liveViews.get(submitted.operationId);
    assert.ok(previous);
    const result = await readActivityTimeline(database, {
      previous: observed.liveViews,
      dependencies: dependencies([submitted], async () => {
        throw new Error("private RPC detail");
      }),
    });
    assert.equal(result.snapshot.phase, "stale");
    assert.equal(result.snapshot.entries[0]?.status, "failed");
    assert.equal(result.snapshot.entries[0]?.freshness, "stale");
    assert.equal(result.liveViews.get(submitted.operationId), previous);
  });

  test("marks a prior final fallback stale when the bounded refresh budget defers it", async () => {
    const older = operation(7, "submitted", 100);
    const observed = await readActivityTimeline(database, {
      dependencies: dependencies([older], async () =>
        publicView(older, "confirmed"),
      ),
    });
    const newer = Array.from(
      { length: MAX_ACTIVITY_REFRESH_ENTRIES },
      (_, index) => operation(index + 100, "submitted", 1_000 + index),
    );
    let refreshCalls = 0;
    const result = await readActivityTimeline(database, {
      previous: observed.liveViews,
      dependencies: dependencies([...newer, older], async (_database, id) => {
        refreshCalls += 1;
        const current = newer.find(({ operationId }) => operationId === id);
        assert.ok(current);
        return publicView(current);
      }),
    });
    const retained = result.snapshot.entries.find(
      ({ operationId }) => operationId === older.operationId,
    );
    assert.equal(refreshCalls, MAX_ACTIVITY_REFRESH_ENTRIES);
    assert.equal(result.snapshot.phase, "stale");
    assert.equal(retained?.status, "confirmed");
    assert.equal(retained?.freshness, "stale");
  });

  test("bounds refresh count and publishes only the newest capped timeline, leaving older records outside Activity controls", async () => {
    const operations = Array.from(
      { length: MAX_ACTIVITY_TIMELINE_ENTRIES + 8 },
      (_, index) => operation(index + 10),
    );
    let calls = 0;
    let active = 0;
    let maximumActive = 0;
    const result = await readActivityTimeline(database, {
      dependencies: dependencies(operations, async (_database, operationId) => {
        calls += 1;
        active += 1;
        maximumActive = Math.max(maximumActive, active);
        await Promise.resolve();
        active -= 1;
        const current = operations.find(
          (candidate) => candidate.operationId === operationId,
        );
        assert.ok(current);
        return publicView(current);
      }),
    });
    assert.equal(calls, MAX_ACTIVITY_REFRESH_ENTRIES);
    assert.ok(maximumActive <= MAX_ACTIVITY_REFRESH_CONCURRENCY);
    assert.equal(result.snapshot.entries.length, MAX_ACTIVITY_TIMELINE_ENTRIES);
    assert.equal(result.snapshot.truncated, true);
    assert.equal(
      operations.filter(
        ({ operationId }) =>
          !result.snapshot.entries.some(
            (entry) => entry.operationId === operationId,
          ),
      ).length,
      8,
    );
    assert.deepEqual(
      result.snapshot.entries.map((entry) => entry.operationId),
      [...operations]
        .sort(
          (left, right) =>
            right.updatedAt - left.updatedAt ||
            right.createdAt - left.createdAt ||
            left.operationId.localeCompare(right.operationId),
        )
        .slice(0, MAX_ACTIVITY_TIMELINE_ENTRIES)
        .map((entry) => entry.operationId),
    );
    assert.equal(result.snapshot.phase, "stale");
    assert.ok(
      result.snapshot.entries.some(
        ({ freshness }) => freshness === "durable-only",
      ),
    );
  });

  test("marks incomplete evidence stale without treating it as failure", async () => {
    const submitted = operation(50);
    const result = await readActivityTimeline(database, {
      dependencies: dependencies([submitted], async () =>
        publicView(submitted, "submitted", "durable-only"),
      ),
    });
    assert.equal(result.snapshot.phase, "stale");
    assert.equal(result.snapshot.entries[0]?.status, "submitted");
    assert.equal(result.snapshot.entries[0]?.freshness, "durable-only");
  });

  test("labels network-derived Activity status without obscuring outcomes", () => {
    const rowSource = readFileSync(
      new URL(
        "../components/activity/ActivityTimelineList.tsx",
        import.meta.url,
      ),
      "utf8",
    );
    const screenSource = readFileSync(
      new URL("../components/activity/ActivityScreen.tsx", import.meta.url),
      "utf8",
    );
    assert.match(screenSource, /snapshot\.phase === "stale"/u);
    assert.match(screenSource, /Network data may be stale/u);
    assert.doesNotMatch(screenSource, /Transaction status[\s\S]*unverified/u);
    assert.match(rowSource, /label: "Confirmed"/u);
    assert.match(rowSource, /label: "Network record changed"/u);
    assert.match(rowSource, /label: "Canceled"/u);
    assert.match(rowSource, /label: "Declined"/u);
    assert.match(rowSource, /return "Delegation revocation"/u);
    assert.match(rowSource, /return "Send"/u);
    assert.match(rowSource, /label: "Failed receipt"/u);
    assert.match(rowSource, /entry\.kind === "earn-workflow-step"/u);
    assert.match(rowSource, /return "Earn step"/u);
    assert.match(
      rowSource,
      /onPress=\{\(\) => onOpen\(entry\.operationId\)\}/u,
    );
    assert.doesNotMatch(
      rowSource,
      /onSubmitSigned|onCheckStatus|onRetryIdenticalBytes|checkedAfterReconciliation/u,
    );
    assert.match(rowSource, /Configured network reports a successful receipt/u);
    assert.match(rowSource, /does not prove finality/u);
    assert.match(
      rowSource,
      /const accessibilityLabel = `\$\{identity\}\.[\s\S]*\$\{accessibilityContextLabel\(entry\)\}/u,
    );
    assert.match(rowSource, /accessibilityHint="Opens transaction details"/u);
    assert.match(
      rowSource,
      /transactionEntry \? \([\s\S]*name="chevron-right"/u,
    );
    assert.doesNotMatch(`${screenSource}\n${rowSource}`, /trust=/u);
  });

  test("observer is non-overlapping and withdraws late activity on stop", async () => {
    let release:
      ((operations: readonly TransactionOperation[]) => void) | undefined;
    let listCalls = 0;
    const published: ActivityTimelineSnapshot[] = [];
    const observer = createActivityTimelineObserver({
      database,
      intervalMs: 60_000,
      publish: (snapshot) => published.push(snapshot),
      dependencies: {
        ...dependencies([]),
        listOperations: () => {
          listCalls += 1;
          return new Promise((resolve) => {
            release = resolve;
          });
        },
      },
    });
    observer.start();
    const first = observer.refresh();
    const second = observer.refresh();
    assert.equal(first, second);
    assert.equal(listCalls, 1);
    observer.stop();
    release?.([operation(60, "interrupted")]);
    await first;
    assert.equal(published.at(-1), PRIVATE_ACTIVITY_TIMELINE_SNAPSHOT);
    assert.equal(
      published.some(({ entries }) => entries.length > 0),
      false,
    );
  });

  test("automatically advances an in-flight timeline row to confirmed", async () => {
    const submitted = operation(73);
    const statuses: string[] = [];
    let refreshCalls = 0;
    const observer = createActivityTimelineObserver({
      database,
      intervalMs: 1_000,
      publish(snapshot) {
        const status = snapshot.entries[0]?.status;
        if (status) statuses.push(status);
      },
      dependencies: dependencies([submitted], async () => {
        refreshCalls += 1;
        return publicView(
          submitted,
          refreshCalls === 1 ? "submitted" : "confirmed",
        );
      }),
    });

    observer.start();
    await observer.refresh();
    assert.equal(statuses.at(-1), "submitted");
    await new Promise((resolve) => setTimeout(resolve, 1_050));
    assert.equal(refreshCalls, 2);
    assert.equal(statuses.at(-1), "confirmed");
    observer.stop();
  });

  test("publishes fresh confirmed evidence before its best-effort local-recipient hook", async () => {
    const submitted = operation(72);
    const order: string[] = [];
    const observer = createActivityTimelineObserver({
      database,
      intervalMs: 60_000,
      publish(snapshot) {
        if (snapshot.phase === "ready") order.push("published");
      },
      onFreshConfirmedLocalSend(operation, observed) {
        order.push(`${operation.operationId}:${observed.receiptStatus}`);
      },
      dependencies: dependencies([submitted], async () =>
        publicView(submitted, "confirmed"),
      ),
    });
    observer.start();
    await observer.refresh();
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.deepEqual(order, ["published", `${submitted.operationId}:0x1`]);
    observer.stop();
  });

  test("keeps Activity visible across tab blur but withdraws it on app background", () => {
    const hookSource = readFileSync(
      new URL("./useActivityTimeline.ts", import.meta.url),
      "utf8",
    );
    assert.match(
      hookSource,
      /focusedRef\.current = false;\s+observerRef\.current\?\.pause\(\);\s+setRefreshing\(false\);/u,
    );
    assert.match(
      hookSource,
      /if \(state !== "active"\) \{\s+observerRef\.current\?\.stop\(\);/u,
    );
    assert.match(
      hookSource,
      /else if \(focusedRef\.current\) \{\s+observerRef\.current\?\.start\(\);/u,
    );
  });

  test("pause retains a visible snapshot and resumes without publishing loading", async () => {
    const published: ActivityTimelineSnapshot[] = [];
    const observer = createActivityTimelineObserver({
      database,
      intervalMs: 60_000,
      publish: (snapshot) => published.push(snapshot),
      dependencies: dependencies([]),
    });

    observer.start();
    await observer.refresh();
    assert.equal(published.at(-1)?.phase, "ready");

    observer.pause();
    assert.equal(published.at(-1)?.phase, "ready");
    const publicationsBeforeResume = published.length;

    observer.start();
    assert.equal(published.length, publicationsBeforeResume);
    await observer.refresh();
    assert.equal(published.at(-1)?.phase, "ready");
    observer.stop();
    assert.equal(published.at(-1), PRIVATE_ACTIVITY_TIMELINE_SNAPSHOT);
  });

  test("foreground restart begins a fresh cycle after cancellation settles", async () => {
    let releaseFirst: (() => void) | undefined;
    let listCalls = 0;
    const published: ActivityTimelineSnapshot[] = [];
    const observer = createActivityTimelineObserver({
      database,
      intervalMs: 60_000,
      publish: (snapshot) => published.push(snapshot),
      dependencies: {
        ...dependencies([]),
        listOperations: () => {
          listCalls += 1;
          if (listCalls > 1) return Promise.resolve([]);
          return new Promise((resolve) => {
            releaseFirst = () => resolve([]);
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
    assert.equal(listCalls, 2);
    assert.equal(published.at(-1)?.phase, "ready");
    observer.stop();
  });

  test("initial validation failure exposes a coarse empty error state", async () => {
    const published: ActivityTimelineSnapshot[] = [];
    const observer = createActivityTimelineObserver({
      database,
      intervalMs: 60_000,
      publish: (snapshot) => published.push(snapshot),
      dependencies: {
        ...dependencies([]),
        listOperations: async () => {
          throw new Error("private database detail");
        },
      },
    });
    observer.start();
    await observer.refresh();
    assert.equal(published.at(-1)?.phase, "error");
    assert.deepEqual(published.at(-1)?.entries, []);
    observer.stop();
  });
});
