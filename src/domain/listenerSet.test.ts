import assert from "node:assert/strict";
import test from "node:test";

import { createListenerSet } from "./listenerSet";

test("createListenerSet isolates listener failures and supports unsubscribe", () => {
  const events = createListenerSet<[number]>();
  const seen: number[] = [];
  const offThrow = events.subscribe(() => {
    throw new Error("listener failure");
  });
  const offRecord = events.subscribe((value) => {
    seen.push(value);
  });
  events.notify(1);
  offRecord();
  events.notify(2);
  offThrow();
  assert.deepEqual(seen, [1]);
});
