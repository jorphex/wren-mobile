import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  completeProductOnboarding,
  createFreshProductState,
  revalidateProductState,
} from "./productState";

describe("product state", () => {
  test("has one authority-free fresh state", () => {
    assert.deepEqual(createFreshProductState(), {
      onboarding: "fresh",
      completedAt: null,
    });
    assert.ok(Object.isFrozen(createFreshProductState()));
  });

  test("only accepts exact persisted state", () => {
    assert.deepEqual(
      revalidateProductState({ onboarding: "complete", completedAt: 1 }),
      {
        onboarding: "complete",
        completedAt: 1,
      },
    );
    for (const candidate of [
      { onboarding: "fresh", completedAt: 1 },
      { onboarding: "complete", completedAt: null },
      { onboarding: "complete", completedAt: 0 },
      { onboarding: "other", completedAt: null },
      { onboarding: "fresh", completedAt: null, signerId: "local:unexpected" },
      null,
    ]) {
      assert.throws(() => revalidateProductState(candidate));
    }
  });

  test("requires a bounded positive completion time", () => {
    assert.throws(() => completeProductOnboarding(Number.MAX_SAFE_INTEGER + 1));
    assert.throws(() => completeProductOnboarding(0));
  });
});
