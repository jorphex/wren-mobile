import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = (path: string) => readFileSync(path, "utf8");

test("shared direct-press feedback honours Reduce Motion while retaining a visible pressed state", () => {
  const feedback = source("src/components/useWrenPressFeedback.ts");

  assert.match(feedback, /useWrenReducedMotion()/u);
  assert.match(feedback, /duration: wrenMotion\.tactile/u);
  assert.match(feedback, /translateY/u);
  assert.match(feedback, /outputRange: \[2, 0\]/u);
  assert.match(feedback, /setPressed\(true\)/u);
  assert.match(feedback, /if \(reduceMotion\)/u);
});

test("raised wallet controls use tactile feedback while ordinary list rows stay flat", () => {
  for (const path of [
    "src/components/home/HomeQuickActions.tsx",
    "src/components/home/HomeAccountHeader.tsx",
  ]) {
    const surface = source(path);
    assert.match(surface, /useWrenPressFeedback/u, path);
    assert.match(surface, /onPressIn=\{[^}]*\.onPressIn\}/u, path);
    assert.match(surface, /onPressOut=\{[^}]*\.onPressOut\}/u, path);
    assert.match(surface, /\.pressed\s*&&/u, path);
  }
  for (const path of [
    "src/components/WrenListRow.tsx",
    "src/components/activity/ActivityTimelineList.tsx",
    "src/components/earn/EarnPrimitives.tsx",
  ]) {
    assert.doesNotMatch(source(path), /useWrenPressFeedback/u, path);
  }
});
