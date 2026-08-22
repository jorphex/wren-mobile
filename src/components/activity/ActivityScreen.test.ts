import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = readFileSync(
  "src/components/activity/ActivityScreen.tsx",
  "utf8",
);

test("Activity visibility is a destination button, while narrow filters stack before labels crowd", () => {
  const controls = source.slice(
    source.indexOf("function ActivityControls"),
    source.indexOf("function FilterRow"),
  );

  assert.match(controls, /<WrenButton/u);
  assert.match(controls, /Show current Activity/u);
  assert.match(controls, /Show archived Activity/u);
  assert.doesNotMatch(controls, /WrenSelectionGroup/u);
  assert.match(source, /useWindowDimensions/u);
  assert.match(source, /const stacked = largeText \|\| width <= 360/u);
  assert.match(source, /filterStacked: \{ flexBasis: "100%", minWidth: 0 \}/u);
});
