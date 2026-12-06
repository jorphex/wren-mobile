import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  DEFAULT_ACTIVITY_NOTIFICATION_PREFERENCES,
  type ActivityNotificationPreferences,
} from "../adapters/asyncStorage/notificationPreferences";
import type {
  ActivityTimelineEntry,
  ActivityTimelineSnapshot,
  IncomingErc20ActivityTimelineEntry,
  NativeTransferActivityTimelineEntry,
  OnchainActivityTimelineEntry,
} from "./activityTimeline";
import {
  ACTIVITY_ALERT_MAX_AGE_MS,
  LOCAL_ACTIVITY_NOTIFICATION_KIND,
  isLocalActivityNotificationData,
  processActivityNotificationCycle,
  type ActivityNotificationPorts,
  type LocalActivityNotification,
} from "./activityNotifications";

const LOCAL_ADDRESS = `0x${"1".repeat(40)}`;
const WATCH_ADDRESS = `0x${"2".repeat(40)}`;
const HASH_A = `0x${"a".repeat(64)}` as const;
const HASH_B = `0x${"b".repeat(64)}` as const;
const HASH_C = `0x${"c".repeat(64)}` as const;
const NOW = 1_700_000_600_000;

function incomingEntry(
  overrides: Partial<IncomingErc20ActivityTimelineEntry> = {},
): IncomingErc20ActivityTimelineEntry {
  return Object.freeze({
    kind: "incoming-erc20",
    operationId: `inc20:${"1".repeat(32)}`,
    chainId: "eip155:1",
    accountAddress: LOCAL_ADDRESS,
    contractAddress: `0x${"9".repeat(40)}`,
    amountBaseUnits: 100n,
    transactionHash: HASH_A,
    blockNumber: 100n,
    blockHash: `0x${"f".repeat(64)}`,
    createdAt: NOW - 5_000,
    updatedAt: NOW - 5_000,
    status: "confirmed",
    freshness: "local",
    ...overrides,
  });
}

function onchainEntry(
  overrides: Partial<OnchainActivityTimelineEntry> = {},
): OnchainActivityTimelineEntry {
  return Object.freeze({
    kind: "onchain",
    operationId: `onchain:${"2".repeat(32)}`,
    chainId: "eip155:1",
    accountAddress: LOCAL_ADDRESS,
    transactionHash: HASH_B,
    from: LOCAL_ADDRESS,
    to: `0x${"8".repeat(40)}`,
    action: "Send",
    valueBaseUnits: 1n,
    createdAt: NOW - 5_000,
    updatedAt: NOW - 5_000,
    status: "confirmed",
    freshness: "local",
    ...overrides,
  });
}

function localTxEntry(
  hash: `0x${string}`,
): NativeTransferActivityTimelineEntry {
  return Object.freeze({
    kind: "native-transfer",
    operationId: `txop:${"3".repeat(32)}`,
    chainId: "eip155:1",
    from: LOCAL_ADDRESS,
    to: `0x${"8".repeat(40)}`,
    valueBaseUnits: 1n,
    nonce: 1n,
    transactionHash: hash,
    createdAt: NOW - 10_000,
    updatedAt: NOW - 5_000,
    recordedSubmissionAt: NOW - 10_000,
    status: "confirmed",
    confirmations: 1n,
    networkSubmission: "recorded",
    freshness: "fresh",
    reorged: false,
  });
}

function snapshot(
  entries: readonly ActivityTimelineEntry[],
): ActivityTimelineSnapshot {
  return Object.freeze({
    phase: "ready",
    entries: Object.freeze(entries),
    refreshedAtMs: NOW,
    truncated: false,
  });
}

function makePorts(
  preferences: ActivityNotificationPreferences,
  overrides: Partial<ActivityNotificationPorts> = {},
) {
  const posted: LocalActivityNotification[] = [];
  const reserved = new Set<string>();
  const ports: ActivityNotificationPorts = {
    async readPreferences() {
      return preferences;
    },
    async readAccountTypes() {
      return new Map<string, "local" | "watch">([
        [LOCAL_ADDRESS.toLowerCase(), "local"],
        [WATCH_ADDRESS.toLowerCase(), "watch"],
      ]);
    },
    async canPost() {
      return true;
    },
    async reserve(chainId, hash, category) {
      const key = `${chainId}:${hash}:${category}`;
      if (reserved.has(key)) return false;
      reserved.add(key);
      return true;
    },
    async post(notification) {
      posted.push(notification);
    },
    nowMs: () => NOW,
    ...overrides,
  };
  return { ports, posted };
}

describe("activity notification payload validation", () => {
  test("accepts only Wren's detail-free local activity payload", () => {
    assert.equal(
      isLocalActivityNotificationData({
        kind: LOCAL_ACTIVITY_NOTIFICATION_KIND,
        route: "/activity",
      }),
      true,
    );
    assert.equal(
      isLocalActivityNotificationData({
        kind: LOCAL_ACTIVITY_NOTIFICATION_KIND,
        route: "/settings",
      }),
      false,
    );
    assert.equal(
      isLocalActivityNotificationData({
        kind: LOCAL_ACTIVITY_NOTIFICATION_KIND,
        route: "/activity",
        extra: "leak",
      }),
      false,
    );
  });
});

describe("activity notification cycle", () => {
  test("notifies per opted-in category with detail-free titles and skips disabled categories", async () => {
    const enabledAt = NOW - 60_000;
    const { ports, posted } = makePorts({
      incomingTransfers: { enabled: true, enabledAtMs: enabledAt },
      externalActivity: { enabled: true, enabledAtMs: enabledAt },
      watchAddresses: { enabled: true, enabledAtMs: enabledAt },
    });

    const result = await processActivityNotificationCycle(
      snapshot([
        incomingEntry(),
        onchainEntry(),
        incomingEntry({
          operationId: `inc20:${"4".repeat(32)}`,
          accountAddress: WATCH_ADDRESS,
          transactionHash: HASH_C,
        }),
      ]),
      "background",
      ports,
    );

    assert.equal(result.outcome, "processed");
    assert.equal(result.posted, 3);
    assert.deepEqual(
      posted.map((n) => n.title),
      [
        "Incoming transfer received",
        "External account activity",
        "Watch account activity",
      ],
    );
    for (const n of posted) {
      assert.equal(n.body, "Open Activity for details.");
      assert.equal(n.route, "/activity");
    }
  });

  test("suppresses stale historical activity, pre-opt-in entries, and local-submitted tx duplicates", async () => {
    const enabledAt = NOW - 60_000;
    const { ports, posted } = makePorts({
      incomingTransfers: { enabled: true, enabledAtMs: enabledAt },
      externalActivity: { enabled: true, enabledAtMs: enabledAt },
      watchAddresses: { enabled: false, enabledAtMs: null },
    });

    const result = await processActivityNotificationCycle(
      snapshot([
        // Stale (older than 15m recency window)
        incomingEntry({
          createdAt: NOW - ACTIVITY_ALERT_MAX_AGE_MS - 1_000,
        }),
        // Observed before user opted in
        incomingEntry({
          transactionHash: HASH_C,
          createdAt: enabledAt - 1,
        }),
        // Matches a local submitted tx (must not double-notify)
        localTxEntry(HASH_B),
        onchainEntry({ transactionHash: HASH_B }),
        // Watch address while watchAddresses opt-in is off
        incomingEntry({
          accountAddress: WATCH_ADDRESS,
          transactionHash: `0x${"d".repeat(64)}`,
        }),
      ]),
      "background",
      ports,
    );

    assert.equal(result.outcome, "processed");
    assert.equal(result.candidates, 0);
    assert.equal(posted.length, 0);
  });

  test("skips completely in foreground or when all categories are off", async () => {
    const { ports, posted } = makePorts(
      DEFAULT_ACTIVITY_NOTIFICATION_PREFERENCES,
    );
    const disabled = await processActivityNotificationCycle(
      snapshot([incomingEntry()]),
      "background",
      ports,
    );
    assert.equal(disabled.outcome, "disabled");
    assert.equal(posted.length, 0);

    const fg = await processActivityNotificationCycle(
      snapshot([incomingEntry()]),
      "active",
      ports,
    );
    assert.equal(fg.outcome, "foreground");
  });
});
