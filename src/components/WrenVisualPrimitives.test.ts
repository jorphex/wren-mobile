import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = (name: string) =>
  readFile(new URL(`./${name}`, import.meta.url), "utf8");

test("shared selections use a compact rail without approval marks", async () => {
  const selection = await source("WrenSelection.tsx");

  assert.match(selection, /accessibilityRole="radio"/u);
  assert.match(
    selection,
    /accessibilityState=\{\{ checked: selected, disabled \}\}/u,
  );
  assert.match(selection, /selected && styles\.labelSelected/u);
  assert.match(selection, /style=\{styles\.selectedRail\}/u);
  assert.doesNotMatch(selection, /WrenIcon/u);
  assert.doesNotMatch(selection, /name="(?:check|verified)"/u);
  assert.match(selection, /borderRadius: 0/u);
  assert.match(selection, /minHeight: wrenTargets\.action/u);
  assert.match(selection, /hitSlop=\{compact \? 4 : undefined\}/u);
  assert.doesNotMatch(selection, /borderRadius: 999/u);
  assert.doesNotMatch(selection, />\s*Selected\s*</u);
});

test("switch and header actions preserve compact native geometry", async () => {
  const [switchSource, headerAction, screen] = await Promise.all([
    source("WrenSwitch.tsx"),
    source("WrenHeaderAction.tsx"),
    source("WrenScreen.tsx"),
  ]);

  assert.match(switchSource, /height: 24/u);
  assert.match(switchSource, /thumb: 18/u);
  assert.match(switchSource, /width: 44/u);
  assert.match(switchSource, /wrenSwitchThumbTravel\(\)/u);
  assert.match(switchSource, /compact && styles\.controlCompact/u);
  assert.match(switchSource, /borderBottomWidth: 0/u);
  assert.match(headerAction, /minHeight: wrenTargets\.action/u);
  assert.match(headerAction, /minWidth: wrenTargets\.action/u);
  assert.match(headerAction, /readonly label: string/u);
  assert.match(screen, /alwaysBounceVertical=\{false\}/u);
  assert.match(screen, /overScrollMode="never"/u);
  assert.match(screen, /paddingBottom: wrenSpace\[4\]/u);
});

test("assigned routes consume shared selection and header action primitives", async () => {
  const [
    activity,
    inspector,
    settingsData,
    addToken,
    assets,
    manageAssets,
    earnIndex,
    earnDetail,
  ] = await Promise.all([
    readFile(new URL("./activity/ActivityScreen.tsx", import.meta.url), "utf8"),
    readFile(
      new URL("./inspector/ReadOnlyInspectorScreen.tsx", import.meta.url),
      "utf8",
    ),
    readFile(
      new URL("./settings/SettingsDataScreen.tsx", import.meta.url),
      "utf8",
    ),
    readFile(new URL("../../app/assets/add.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/assets/index.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/assets/manage.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/earn/index.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/earn/[id].tsx", import.meta.url), "utf8"),
  ]);

  for (const route of [
    activity,
    inspector,
    settingsData,
    addToken,
    earnDetail,
  ]) {
    assert.match(route, /WrenSelectionOption/u);
  }
  assert.match(activity, /WrenHeaderAction/u);
  assert.match(assets, /WrenHeaderAction/u);
  assert.match(manageAssets, /WrenHeaderAction/u);
  assert.match(earnIndex, /WrenHeaderAction/u);
  assert.match(earnDetail, /WrenHeaderAction/u);
  assert.doesNotMatch(addToken, /, selected/u);
});
