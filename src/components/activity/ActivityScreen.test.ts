import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = readFileSync(
  "src/components/activity/ActivityScreen.tsx",
  "utf8",
);

test("Activity filters use compact progressive disclosure without archive clutter", () => {
  const controls = source.slice(
    source.indexOf("function ActivityControls"),
    source.indexOf("function FilterRow"),
  );

  assert.match(controls, /<WrenButton/u);
  assert.match(controls, /Filter activity/u);
  assert.match(controls, /expanded/u);
  assert.doesNotMatch(controls, /WrenSelectionGroup/u);
  assert.doesNotMatch(controls, /Show current|Show archived|archivedCount/u);
  assert.doesNotMatch(source, /label="Archive"|Restore to Activity/u);
  assert.match(source, /timelineRowSpacing/u);
  assert.match(source, /borderTopColor: wrenColors\.separator/u);
  assert.match(source, /borderTopWidth: 1/u);
  assert.match(source, /useWindowDimensions/u);
  assert.match(source, /const stacked = largeText \|\| width < 360/u);
  assert.match(source, /filterStacked: \{ flexBasis: "100%", minWidth: 0 \}/u);
  assert.match(source, /snapshot\.entries\.length > 0 \? \(/u);
});
