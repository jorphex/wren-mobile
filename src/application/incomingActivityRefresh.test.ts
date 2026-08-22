import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, test } from "node:test";

import { createIncomingActivityRefresh } from "./incomingActivityRefresh";

const nextTurn = () => new Promise<void>((resolve) => setImmediate(resolve));

describe("incoming Activity refresh lifecycle", () => {
  test("the Activity route scopes scans to focus and refreshes after the scan", async () => {
    const source = await readFile(
      new URL("../../app/(tabs)/activity.tsx", import.meta.url),
      "utf8",
    );

    assert.match(source, /useFocusEffect\(/u);
    assert.match(source, /incoming\.cancel\(\);/u);
    assert.match(
      source,
      /const \[refreshIndicatorVisible, setRefreshIndicatorVisible\]/u,
    );
    assert.match(
      source,
      /if \(!\(await refreshIncoming\(\)\)\) return;\s+if \(generation !== refreshGeneration\.current \|\| !isInteractive\(\)\)\s+return;\s+await Promise\.all\(\[refreshTimeline\(\), loadArchives\(\)\]\);/u,
    );
    assert.match(
      source,
      /if \(resetUncertain\) \{[\s\S]*setRefreshIndicatorVisible\(true\)/u,
    );
    assert.match(source, /refreshing=\{refreshIndicatorVisible\}/u);
    assert.match(source, /refreshActivity\(false\)/u);
    assert.doesNotMatch(source, /refreshing=\{timeline\.refreshing/u);
  });

  test("announces the complete Activity refresh while the incoming scan runs", async () => {
    const source = await readFile(
      new URL("../components/activity/ActivityScreen.tsx", import.meta.url),
      "utf8",
    );

    assert.match(source, /Refreshing Activity…/u);
    assert.match(source, /accessibilityLiveRegion="polite"/u);
  });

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
