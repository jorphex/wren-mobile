import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, test } from "node:test";

import type {
  ActivityTimelineEntry,
  ActivityTimelineSnapshot,
  NativeTransferActivityTimelineEntry,
} from "./activityTimeline";
import {
  isLocalTransactionNotificationData,
  LONG_PENDING_TRANSACTION_NOTIFICATION_MS,
  LOCAL_TRANSACTION_NOTIFICATION_KIND,
  MAX_TRANSACTION_NOTIFICATIONS_PER_CYCLE,
  processTransactionNotificationCycle,
  type TransactionNotificationPorts,
} from "./transactionNotifications";

const operationId = `txop:${"1".repeat(32)}` as const;
const hash = `0x${"2".repeat(64)}` as const;

function entry(
  overrides: Partial<NativeTransferActivityTimelineEntry> = {},
): NativeTransferActivityTimelineEntry {
  return Object.freeze({
    kind: "native-transfer",
    operationId,
    chainId: "eip155:1",
    from: `0x${"3".repeat(40)}`,
    to: `0x${"4".repeat(40)}`,
    valueBaseUnits: 1n,
    nonce: 0n,
    transactionHash: hash,
    createdAt: 1,
    updatedAt: 2,
    recordedSubmissionAt: 2,
    status: "confirmed",
    confirmations: 1n,
    networkSubmission: "recorded",
    freshness: "fresh",
    reorged: false,
    ...overrides,
  });
}

function snapshot(
  entries: readonly ActivityTimelineEntry[],
): ActivityTimelineSnapshot {
  return Object.freeze({
    phase: "ready",
    entries: Object.freeze(entries),
    refreshedAtMs: 10,
    truncated: false,
  });
}

function ports(
  overrides: Partial<TransactionNotificationPorts> = {},
): Readonly<{
  calls: string[];
  value: TransactionNotificationPorts;
}> {
  const calls: string[] = [];
  const value: TransactionNotificationPorts = {
    async readPreference() {
      calls.push("preference");
      return { preference: "on", enabledAtMs: 1 };
    },
    async canPost() {
      calls.push("permission");
      return true;
    },
    async reserve(reservation) {
      calls.push(
        `reserve:${reservation.operationId}:${reservation.hash}:${reservation.terminalStatus}:${reservation.reservedAtMs}`,
      );
      return true;
    },
    async post(notification) {
      calls.push(
        `post:${notification.title}:${notification.body}:${notification.route}:${notification.operationId}`,
      );
    },
    nowMs: () => 50,
    ...overrides,
  };
  return Object.freeze({
    calls,
    value,
  });
}

describe("local transaction notification admission", () => {
  test("accepts only Wren's exact non-sensitive Activity payload", () => {
    assert.equal(
      isLocalTransactionNotificationData({
        kind: LOCAL_TRANSACTION_NOTIFICATION_KIND,
        route: `/activity/${operationId}`,
      }),
      true,
    );
    assert.equal(
      isLocalTransactionNotificationData({
        kind: LOCAL_TRANSACTION_NOTIFICATION_KIND,
        route: `/activity/${operationId}`,
        hash: `0x${"1".repeat(64)}`,
      }),
      false,
    );
    assert.equal(
      isLocalTransactionNotificationData({
        kind: LOCAL_TRANSACTION_NOTIFICATION_KIND,
        route: "/activity/not-an-operation",
      }),
      false,
    );
  });
  test("reserves before posting one fresh background terminal outcome", async () => {
    const harness = ports();
    const result = await processTransactionNotificationCycle(
      snapshot([entry()]),
      "background",
      harness.value,
    );
    assert.deepEqual(result, {
      outcome: "processed",
      candidates: 1,
      posted: 1,
      reserved: 1,
    });
    assert.deepEqual(harness.calls, [
      "preference",
      "permission",
      `reserve:${operationId}:${hash}:confirmed:50`,
      `post:Transaction confirmed:Open Activity for details.:/activity/${operationId}:${operationId}`,
    ]);
  });

  test("does no storage or OS work in foreground or while opted out", async () => {
    const foreground = ports();
    assert.equal(
      (
        await processTransactionNotificationCycle(
          snapshot([entry()]),
          "active",
          foreground.value,
        )
      ).outcome,
      "foreground",
    );
    assert.deepEqual(foreground.calls, []);

    const disabled = ports({
      readPreference: async () => ({ preference: "off", enabledAtMs: null }),
    });
    assert.equal(
      (
        await processTransactionNotificationCycle(
          snapshot([entry()]),
          "background",
          disabled.value,
        )
      ).outcome,
      "disabled",
    );
    assert.deepEqual(disabled.calls, []);
  });

  test("requires permission before a durable reservation", async () => {
    const harness = ports({
      async canPost() {
        harness.calls.push("permission");
        return false;
      },
    });
    const result = await processTransactionNotificationCycle(
      snapshot([entry()]),
      "background",
      harness.value,
    );
    assert.equal(result.outcome, "permission-unavailable");
    assert.deepEqual(harness.calls, ["preference", "permission"]);
  });

  test("withdraws before reservation when the app returns to foreground", async () => {
    let background = true;
    let releasePermission: (() => void) | undefined;
    const permission = new Promise<void>((resolve) => {
      releasePermission = resolve;
    });
    const harness = ports({
      async canPost() {
        harness.calls.push("permission");
        await permission;
        return true;
      },
      isBackground: () => background,
    });
    const processing = processTransactionNotificationCycle(
      snapshot([entry()]),
      "background",
      harness.value,
    );
    await new Promise<void>((resolve) => setImmediate(resolve));
    background = false;
    releasePermission?.();
    const result = await processing;
    assert.equal(result.outcome, "foreground");
    assert.deepEqual(harness.calls, ["preference", "permission"]);
  });

  test("does not notify for transactions submitted before opt-in", async () => {
    const harness = ports({
      readPreference: async () => ({ preference: "on", enabledAtMs: 3 }),
    });
    const result = await processTransactionNotificationCycle(
      snapshot([
        entry({ recordedSubmissionAt: 2, updatedAt: 4 }),
        entry({ recordedSubmissionAt: 3, updatedAt: 4 }),
      ]),
      "background",
      harness.value,
    );
    assert.equal(result.candidates, 1);
    assert.equal(result.posted, 1);
  });

  test("rejects stale, uncertain, and unqualified display evidence", async () => {
    const harness = ports();
    const result = await processTransactionNotificationCycle(
      snapshot([
        entry({ freshness: "stale" }),
        entry({ networkSubmission: "uncertain" }),
        entry({ reorged: true, status: "confirmed" }),
        entry({ status: "submitted", confirmations: null }),
      ]),
      "background",
      harness.value,
    );
    assert.deepEqual(result, {
      outcome: "processed",
      candidates: 0,
      posted: 0,
      reserved: 0,
    });
    assert.deepEqual(harness.calls, ["preference", "permission"]);
  });

  test("uses separate at-most-once outcomes for reorg, long pending, and stopped monitoring", async () => {
    const reorged = entry({ status: "reorged", confirmations: null });
    const pending = entry({
      operationId: `txop:${"5".repeat(32)}`,
      transactionHash: `0x${"6".repeat(64)}`,
      status: "submitted",
      recordedSubmissionAt: 1,
    });
    const stopped = entry({
      operationId: `txop:${"7".repeat(32)}`,
      transactionHash: `0x${"8".repeat(64)}`,
      status: "monitoring-stopped",
      freshness: "durable-only",
    });
    const harness = ports({
      nowMs: () => LONG_PENDING_TRANSACTION_NOTIFICATION_MS + 1,
    });
    const result = await processTransactionNotificationCycle(
      snapshot([reorged, pending, stopped]),
      "background",
      harness.value,
    );
    assert.deepEqual(result, {
      outcome: "processed",
      candidates: 3,
      posted: 3,
      reserved: 3,
    });
    assert.equal(
      harness.calls.some((call) => call.includes(":reorged:")),
      true,
    );
    assert.equal(
      harness.calls.some((call) => call.includes(":long-pending:")),
      true,
    );
    assert.equal(
      harness.calls.some((call) => call.includes(":monitoring-stopped:")),
      true,
    );
    assert.equal(
      harness.calls.some((call) => call.includes("Transaction still pending")),
      true,
    );
  });

  test("caps work and never retries a reserved scheduler failure", async () => {
    let scheduled = 0;
    const harness = ports({
      async post() {
        scheduled += 1;
        throw new Error("scheduler");
      },
    });
    const entries = Array.from(
      { length: MAX_TRANSACTION_NOTIFICATIONS_PER_CYCLE + 5 },
      (_, index) =>
        entry({
          operationId: `txop:${index.toString(16).padStart(32, "0")}`,
          transactionHash: `0x${index.toString(16).padStart(64, "0")}`,
        }),
    );
    const result = await processTransactionNotificationCycle(
      snapshot(entries),
      "background",
      harness.value,
    );
    assert.equal(result.candidates, MAX_TRANSACTION_NOTIFICATIONS_PER_CYCLE);
    assert.equal(result.reserved, MAX_TRANSACTION_NOTIFICATIONS_PER_CYCLE);
    assert.equal(result.posted, 0);
    assert.equal(scheduled, MAX_TRANSACTION_NOTIFICATIONS_PER_CYCLE);
  });

  test("fails closed for preference, permission, clock, and reservation errors", async () => {
    const preference = ports({
      readPreference: async () => {
        throw new Error("db");
      },
    });
    assert.equal(
      (
        await processTransactionNotificationCycle(
          snapshot([entry()]),
          "background",
          preference.value,
        )
      ).outcome,
      "unavailable",
    );

    const clock = ports({
      nowMs: () => Number.NaN,
    });
    assert.equal(
      (
        await processTransactionNotificationCycle(
          snapshot([entry()]),
          "background",
          clock.value,
        )
      ).outcome,
      "unavailable",
    );

    const reservation = ports({
      reserve: async () => {
        throw new Error("db");
      },
    });
    const result = await processTransactionNotificationCycle(
      snapshot([entry({ status: "failed", confirmations: 1n })]),
      "background",
      reservation.value,
    );
    assert.deepEqual(result, {
      outcome: "processed",
      candidates: 1,
      posted: 0,
      reserved: 0,
    });
  });
});

test("the root monitor records opted-in recipients in foreground and lifecycle-fences notification delivery", async () => {
  const source = await readFile(
    new URL(
      "../components/TransactionNotificationMonitor.tsx",
      import.meta.url,
    ),
    "utf8",
  );
  assert.match(source, /recentRecipientsEnabled\(database\)/u);
  assert.match(source, /state !== "active" && state !== "background"/u);
  assert.match(source, /subscribeToRecentRecipients/u);
  assert.match(source, /isBackground: \(\) =>/u);
  assert.match(source, /cycleController\?\.abort\(\)/u);
  assert.match(source, /attempts < 8/u);

  const activityHook = await readFile(
    new URL("./useActivityTimeline.ts", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(activityHook, /recordConfirmedRecentRecipient/u);
});
