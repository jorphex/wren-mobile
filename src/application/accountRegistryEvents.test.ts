import assert from "node:assert/strict";
import test from "node:test";

import {
  createDeferredAccountRegistryNotification,
  subscribeToAccountRegistry,
} from "./accountRegistryEvents";

test("deferred account notifications publish once only after an explicit flush", () => {
  const notification = createDeferredAccountRegistryNotification();
  let calls = 0;
  const unsubscribe = subscribeToAccountRegistry(() => {
    calls += 1;
  });
  try {
    notification.flush();
    notification.defer();
    notification.defer();
    assert.equal(calls, 0);
    notification.flush();
    notification.flush();
    assert.equal(calls, 1);
  } finally {
    unsubscribe();
  }
});
