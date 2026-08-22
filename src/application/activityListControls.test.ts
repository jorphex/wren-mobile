import assert from "node:assert/strict";
import { describe, test } from "node:test";

import type { NativeTransferActivityTimelineEntry } from "./activityTimeline";
import {
  activityStatusChoice,
  availableActivityStatusChoices,
  canClearActivityEntry,
  DEFAULT_ACTIVITY_LIST_FILTERS,
  filterActivityEntries,
  normalizeActivityListFilters,
} from "./activityListControls";

const operationId = `txop:${"1".repeat(32)}` as const;
function entry(
  overrides: Partial<NativeTransferActivityTimelineEntry> = {},
): NativeTransferActivityTimelineEntry {
  return Object.freeze({
    kind: "native-transfer",
    operationId,
    chainId: "eip155:1",
    from: `0x${"2".repeat(40)}`,
    to: `0x${"3".repeat(40)}`,
    valueBaseUnits: 1n,
    nonce: 0n,
    transactionHash: `0x${"4".repeat(64)}`,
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

describe("bounded local Activity controls", () => {
  test("only exposes status filters that can change the result", () => {
    assert.equal(activityStatusChoice("signed"), "in-progress");
    assert.equal(activityStatusChoice("approved"), "complete");
    assert.equal(activityStatusChoice("reorged"), "needs-attention");
    assert.deepEqual(
      availableActivityStatusChoices([
        entry({ status: "confirmed" }),
        entry({
          operationId: `txop:${"6".repeat(32)}`,
          status: "failed",
        }),
      ]),
      ["complete", "needs-attention"],
    );
    assert.deepEqual(
      availableActivityStatusChoices([entry({ status: "confirmed" })]),
      ["complete"],
    );
  });

  test("filters only declared durable fields and local archive state", () => {
    const archived = entry({ operationId: `txop:${"5".repeat(32)}` });
    const current = entry({ status: "submitted" });
    const result = filterActivityEntries(
      [archived, current],
      new Set([archived.operationId]),
      { ...DEFAULT_ACTIVITY_LIST_FILTERS, query: current.to.slice(2, 12) },
    );
    assert.deepEqual(result, [current]);
    assert.deepEqual(
      filterActivityEntries(
        [archived, current],
        new Set([archived.operationId]),
        { ...DEFAULT_ACTIVITY_LIST_FILTERS, visibility: "archived" },
      ),
      [archived],
    );
    assert.deepEqual(
      filterActivityEntries([archived, current], new Set(), {
        ...DEFAULT_ACTIVITY_LIST_FILTERS,
        query: "native transfer",
      }),
      [],
    );
  });

  test("clears a stale hidden filter after Activity changes", () => {
    const archived = entry({ operationId: `txop:${"5".repeat(32)}` });
    const normalized = normalizeActivityListFilters(
      {
        ...DEFAULT_ACTIVITY_LIST_FILTERS,
        chainId: "eip155:10",
        kind: "contract-call",
        query: "0xabc",
        status: "needs-attention",
        visibility: "archived",
      },
      [entry({ status: "confirmed" })],
      new Set([archived.operationId]),
    );
    assert.deepEqual(normalized, DEFAULT_ACTIVITY_LIST_FILTERS);
  });

  test("normalizes choices against the selected archive view", () => {
    const archived = entry({
      operationId: `txop:${"7".repeat(32)}`,
      status: "failed",
    });
    const normalized = normalizeActivityListFilters(
      {
        ...DEFAULT_ACTIVITY_LIST_FILTERS,
        status: "complete",
        visibility: "archived",
      },
      [entry({ status: "confirmed" }), archived],
      new Set([archived.operationId]),
    );
    assert.equal(normalized.visibility, "archived");
    assert.equal(normalized.status, "all");
  });

  test("never offers destructive clearing for live recovery or Earn rows", () => {
    assert.equal(canClearActivityEntry(entry({ status: "confirmed" })), true);
    assert.equal(canClearActivityEntry(entry({ status: "submitted" })), false);
    assert.equal(canClearActivityEntry(entry({ status: "reorged" })), false);
    assert.equal(
      canClearActivityEntry(
        entry({ status: "monitoring-stopped", networkSubmission: "none" }),
      ),
      false,
    );
    assert.equal(
      canClearActivityEntry({
        ...entry(),
        kind: "earn-workflow-step",
      }),
      false,
    );
  });
});
