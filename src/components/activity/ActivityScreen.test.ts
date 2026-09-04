import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = readFileSync(
  "src/components/activity/ActivityScreen.tsx",
  "utf8",
);

test("Activity filters stay visible, tactile, responsive, and free of archive clutter", () => {
  const controls = source.slice(
    source.indexOf("function ActivityControls"),
    source.indexOf("function statusLabel"),
  );

  assert.match(controls, /function FilterControl/u);
  assert.match(controls, /Type ·/u);
  assert.match(controls, /Network ·/u);
  assert.match(controls, /Status ·/u);
  assert.match(controls, /<WrenSheet/u);
  assert.doesNotMatch(controls, /WrenSelectionGroup/u);
  assert.doesNotMatch(controls, /Show current|Show archived|archivedCount/u);
  assert.doesNotMatch(source, /label="Archive"|Restore to Activity/u);
  assert.match(source, /timelineRowSpacing/u);
  assert.match(source, /borderTopColor: wrenColors\.separator/u);
  assert.match(source, /borderTopWidth: 1/u);
  assert.match(source, /useWrenLargeTextLayout/u);
  assert.match(source, /filterBarLargeText: \{ flexWrap: "wrap" \}/u);
  assert.match(source, /filterControlWide: \{ flexBasis: "100%" \}/u);
  assert.match(source, /snapshot\.entries\.length > 0 \? \(/u);
});
