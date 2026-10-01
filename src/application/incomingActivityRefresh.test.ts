import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { createIncomingActivityRefresh } from "./incomingActivityRefresh";

const nextTurn = () => new Promise<void>((resolve) => setImmediate(resolve));

describe("incoming Activity refresh lifecycle", () => {
  test("aborts an active scan and waits before beginning the next generation", async () => {
    const signals: AbortSignal[] = [];
    const releases: (() => void)[] = [];
    const refresh = createIncomingActivityRefresh(
      async (signal) =>
        new Promise<void>((resolve) => {
          signals.push(signal);
          releases.push(resolve);
        }),
    );

    const first = refresh.refresh();
    await nextTurn();
    const second = refresh.refresh();

    assert.equal(signals.length, 1);
    assert.equal(signals[0]?.aborted, true);
    await nextTurn();
    assert.equal(signals.length, 1);

    releases[0]?.();
    await nextTurn();
    assert.equal(signals.length, 2);
    releases[1]?.();

    assert.equal(await first, false);
    assert.equal(await second, true);
  });

  test("a cancellation fences late completion and prevents another queued scan", async () => {
    let resolveScan: (() => void) | undefined;
    let calls = 0;
    const refresh = createIncomingActivityRefresh(
      async () =>
        new Promise<void>((resolve) => {
          calls += 1;
          resolveScan = resolve;
        }),
    );

    const pending = refresh.refresh();
    await nextTurn();
    refresh.cancel();
    resolveScan?.();

    assert.equal(await pending, false);
    assert.equal(calls, 1);
  });
});
