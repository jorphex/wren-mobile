import assert from "node:assert/strict";
import test from "node:test";

import {
  isProtectedNativePresentationActive,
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
