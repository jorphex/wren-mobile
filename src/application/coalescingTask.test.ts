import assert from "node:assert/strict";
import { test } from "node:test";

import { CoalescingTask } from "./coalescingTask";

test("readiness changes during an in-flight attempt coalesce into an immediate retry", async () => {
  let releaseFirst: (() => void) | undefined;
  const firstBlocked = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  const events: string[] = [];
  let settled: (() => void) | undefined;
  const done = new Promise<void>((resolve) => {
    settled = resolve;
  });
  const task = new CoalescingTask(async () => {
    events.push("loading");
    await firstBlocked;
    throw new Error("not ready");
  });

  task.trigger();
  await Promise.resolve();
  task.update(async () => {
    events.push("ready");
    settled?.();
  });
  task.trigger();
  task.trigger();
  releaseFirst?.();
  await done;
  assert.deepEqual(events, ["loading", "ready"]);
});
