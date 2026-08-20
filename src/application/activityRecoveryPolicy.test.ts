import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  canOfferIdenticalByteRetry,
  canStartIdenticalByteRetry,
  updateCheckedUncertain,
} from "./activityRecoveryPolicy";

describe("Activity uncertain-transaction recovery admission", () => {
  test("allows retry only after an exact-hash check finds no evidence", () => {
    const operationId = "operation-1";
    const initial = new Set<string>();
    assert.equal(
      canOfferIdenticalByteRetry(initial, operationId, false),
      false,
    );

    const checked = updateCheckedUncertain(initial, operationId, "no-evidence");
    assert.equal(canOfferIdenticalByteRetry(checked, operationId, false), true);
    assert.equal(canOfferIdenticalByteRetry(checked, operationId, true), false);
  });

  test("withdraws retry after evidence, failure, or cancellation", () => {
    const operationId = "operation-1";
    const checked = new Set([operationId]);
    for (const outcome of ["submitted", "failed", "cancelled"] as const) {
      const next = updateCheckedUncertain(checked, operationId, outcome);
      assert.equal(canOfferIdenticalByteRetry(next, operationId, false), false);
    }
  });

  test("never starts a retry when its destructive confirmation is cancelled", () => {
    const operationId = "operation-1";
    const checked = new Set([operationId]);
    assert.equal(
      canStartIdenticalByteRetry(checked, operationId, false, false),
      false,
    );
    assert.equal(
      canStartIdenticalByteRetry(checked, operationId, false, true),
      true,
    );
  });
});
