import assert from "node:assert/strict";
import test from "node:test";

import {
  isProtectedNativePresentationActive,
  waitForProtectedNativePresentations,
  withProtectedNativePresentation,
} from "./nativePresentation";

test("protected native presentation state is nested and always released", async () => {
  assert.equal(isProtectedNativePresentationActive(), false);
  await withProtectedNativePresentation(async () => {
    assert.equal(isProtectedNativePresentationActive(), true);
    await withProtectedNativePresentation(async () => {
      assert.equal(isProtectedNativePresentationActive(), true);
    });
    assert.equal(isProtectedNativePresentationActive(), true);
  });
  assert.equal(isProtectedNativePresentationActive(), false);

  await assert.rejects(() =>
    withProtectedNativePresentation(async () => {
      throw new Error("terminal failure");
    }),
  );
  assert.equal(isProtectedNativePresentationActive(), false);
});

test("waiters resume only after the final protected presentation settles", async () => {
  let releaseOuter!: () => void;
  const outerBarrier = new Promise<void>((resolve) => {
    releaseOuter = resolve;
  });
  const presentation = withProtectedNativePresentation(async () => {
    await withProtectedNativePresentation(async () => undefined);
    await outerBarrier;
  });
  let resumed = false;
  let shouldRefresh: boolean | undefined;
  const waiter = waitForProtectedNativePresentations().then((value) => {
    resumed = true;
    shouldRefresh = value;
  });

  await Promise.resolve();
  assert.equal(resumed, false);
  releaseOuter();
  await presentation;
  await waiter;
  assert.equal(resumed, true);
  assert.equal(shouldRefresh, true);
  assert.equal(isProtectedNativePresentationActive(), false);
});

test("cancelled app-entry authentication can settle without restoring wallet authority", async () => {
  let release!: () => void;
  const barrier = new Promise<void>((resolve) => {
    release = resolve;
  });
  const presentation = withProtectedNativePresentation(() => barrier, {
    refreshLifecycle: false,
  });
  const waiter = waitForProtectedNativePresentations();
  release();
  await presentation;
  assert.equal(await waiter, false);
  assert.equal(isProtectedNativePresentationActive(), false);
});
