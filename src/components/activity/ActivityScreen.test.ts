import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = readFileSync(
  "src/components/activity/ActivityScreen.tsx",
  "utf8",
);

test("Activity visibility stays secondary while 360 dp filters remain two-up", () => {
  const controls = source.slice(
    source.indexOf("function ActivityControls"),
    source.indexOf("function FilterRow"),
  );

  assert.match(controls, /<Pressable/u);
  assert.match(controls, /Show current/u);
  assert.match(controls, /Show archived/u);
  assert.doesNotMatch(controls, /<WrenButton/u);
  assert.doesNotMatch(controls, /WrenSelectionGroup/u);
  assert.match(source, /useWindowDimensions/u);
  assert.match(source, /const stacked = largeText \|\| width < 360/u);
  assert.match(source, /filterStacked: \{ flexBasis: "100%", minWidth: 0 \}/u);
  assert.match(source, /snapshot\.entries\.length > 0 \? \(/u);
});
