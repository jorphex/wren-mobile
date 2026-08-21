import assert from "node:assert/strict";
import test from "node:test";

import {
  notifyEarnWorkflowChanged,
  subscribeToEarnWorkflowChanges,
} from "./earnWorkflowEvents";

test("Earn workflow wake-ups are process-local, isolated, and unsubscribable", () => {
  let calls = 0;
  const unsubscribeThrowing = subscribeToEarnWorkflowChanges(() => {
    throw new Error("listener failure");
  });
  const unsubscribe = subscribeToEarnWorkflowChanges(() => {
    calls += 1;
  });
  notifyEarnWorkflowChanged();
  assert.equal(calls, 1);
  unsubscribe();
  unsubscribeThrowing();
  notifyEarnWorkflowChanged();
  assert.equal(calls, 1);
});
