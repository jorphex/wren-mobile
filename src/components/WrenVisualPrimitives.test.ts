import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = (name: string) =>
  readFile(new URL(`./${name}`, import.meta.url), "utf8");

test("Perch uses one restrained canvas, quiet cards, and role-correct tactile controls", async () => {
  const [surface, background, button, tokens] = await Promise.all([
    source("WrenSurface.tsx"),
    source("WrenBackground.tsx"),
    source("WrenButton.tsx"),
    readFile(new URL("../design/wren.ts", import.meta.url), "utf8"),
  ]);

  assert.match(tokens, /walletCanvas: "#070907"/u);
  assert.doesNotMatch(tokens, /\n\s*canvas:/u);
  assert.match(tokens, /balance: 29/u);
  assert.match(tokens, /filmFrame: "rgba\(10, 15, 12, 0\.38\)"/u);
  assert.match(tokens, /separator: "rgba\(150, 182, 150, 0\.10\)"/u);
  assert.match(tokens, /export const wrenTactileBevels/u);
  assert.match(tokens, /export const wrenSelectionInset/u);
  assert.match(tokens, /tactile: 90/u);
  assert.match(surface, /wrenColors\.filmFrame/u);
  assert.match(surface, /borderRadius: wrenRadii\.emphasized/u);
  assert.doesNotMatch(
    surface,
    /filmSnapshots|RadialGradient|wrenBevels\.sunken/u,
  );
  assert.match(background, /backgroundColor: wrenColors\.walletCanvas/u);
  assert.match(background, /LinearGradient/u);
  assert.match(background, /<Image/u);
  assert.match(background, /wren-grain\.png/u);
  assert.doesNotMatch(background, /motionSeed|variant/u);
  assert.match(button, /wrenTactileBevels\.primary/u);
  assert.match(button, /wrenTactileBevels\.neutral/u);
  assert.match(button, /wrenPressedBevels/u);
  assert.doesNotMatch(button, /LinearGradient/u);
});

test("shared selections use a whole-surface cue without accents or approval marks", async () => {
  const selection = await source("WrenSelection.tsx");

  assert.match(selection, /accessibilityRole="radio"/u);
  assert.match(
    selection,
    /accessibilityState=\{\{ checked: selected, disabled \}\}/u,
  );
  assert.match(selection, /selected && styles\.labelSelected/u);
  assert.doesNotMatch(selection, /selectedRail/u);
  assert.doesNotMatch(selection, /WrenIcon/u);
  assert.doesNotMatch(selection, /name="(?:check|verified)"/u);
  assert.match(selection, /borderRadius: wrenRadii\.control/u);
  assert.match(selection, /\.\.\.wrenTactileBevels\.neutral/u);
  assert.match(selection, /selectionSurface: \{/u);
  assert.match(selection, /\.\.\.wrenSelectionInset/u);
  assert.match(selection, /\{ opacity: selectionProgress \}/u);
  assert.match(selection, /wrenSelectionFeedback/u);
  assert.match(selection, /Animated\.timing/u);
  assert.match(selection, /useNativeDriver: true/u);
  assert.doesNotMatch(selection, /backgroundColor: selectionProgress/u);
  assert.match(selection, /useWrenReducedMotion/u);
  assert.match(
    selection,
    /<Animated\.View style=\{pressFeedback\.style\}>\s*<Animated\.View/u,
  );
  assert.match(selection, /minHeight: wrenTargets\.action/u);
  assert.doesNotMatch(selection, /hitSlop=/u);
  assert.doesNotMatch(selection, /borderRadius: 999/u);
  assert.doesNotMatch(selection, />\s*Selected\s*</u);
});

test("custom and list selections strengthen the checked label without side accents", async () => {
  const [listRow, home, networks, earn] = await Promise.all([
    source("WrenListRow.tsx"),
    readFile(new URL("../../app/(tabs)/index.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/networks/index.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/earn/[id].tsx", import.meta.url), "utf8"),
  ]);
  assert.match(listRow, /selected && styles\.titleSelected/u);
  assert.match(home, /accessibilityRole="radio"/u);
  assert.match(home, /selected=\{checked\}/u);
  assert.match(home, /selectionRowSeparated/u);
  assert.doesNotMatch(networks, /chainSelected|nameSelected|selectedRail/u);
  assert.match(earn, /selected && styles\.variantChoiceTitleSelected/u);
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
  assert.doesNotMatch(switchSource, /borderBottomWidth/u);
  assert.match(headerAction, /minHeight: wrenTargets\.action/u);
  assert.match(headerAction, /minWidth: wrenTargets\.action/u);
  assert.match(headerAction, /readonly label: string/u);
  assert.match(headerAction, /!focused && styles\.hidden/u);
  assert.match(screen, /alwaysBounceVertical=\{false\}/u);
  assert.match(screen, /overScrollMode="never"/u);
  assert.match(screen, /paddingBottom: wrenSpace\[3\]/u);
  assert.doesNotMatch(screen, /backgroundMotionSeed|motionSeed|variant=/u);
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

  for (const route of [inspector, settingsData, addToken, earnDetail]) {
    assert.match(route, /WrenSelectionOption/u);
  }
  assert.match(activity, /function FilterControl/u);
  assert.match(activity, /<WrenSheet/u);
  assert.match(assets, /<WrenSelectionOption/u);
  assert.match(assets, /accessibilityLabel="Add token"/u);
  assert.doesNotMatch(assets, /WrenHeaderAction/u);
  assert.match(manageAssets, /WrenHeaderAction/u);
  assert.doesNotMatch(activity, /WrenHeaderAction/u);
  assert.doesNotMatch(earnIndex, /WrenHeaderAction/u);
  assert.doesNotMatch(earnDetail, /WrenHeaderAction/u);
  assert.doesNotMatch(addToken, /, selected/u);
});
