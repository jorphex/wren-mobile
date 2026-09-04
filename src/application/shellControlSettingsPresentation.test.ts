import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

const tabs = readFileSync("app/(tabs)/_layout.tsx", "utf8");
const control = readFileSync("app/(tabs)/control.tsx", "utf8");
const settings = readFileSync("app/settings/index.tsx", "utf8");

test("the wallet tab shell owns bottom insets, text scaling, and restrained tab motion", () => {
  assert.match(
    tabs,
    /const tabLabelLineHeight = Math\.ceil\(16 \* Math\.max\(fontScale, 1\)\)/u,
  );
  assert.match(tabs, /const tabBarContentHeight = Math\.max\(/u);
  assert.match(tabs, /\(largeText \? 64 : wrenTargets\.action\) \+ 8/u);
  assert.match(tabs, /36 \+ tabLabelLineHeight \+ 8/u);
  assert.match(
    tabs,
    /const tabBarHeight = tabBarContentHeight \+ insets\.bottom/u,
  );
  assert.match(tabs, /height: tabBarHeight/u);
  assert.match(tabs, /paddingBottom: insets\.bottom \+ 4/u);
  assert.match(tabs, /tabBarAllowFontScaling: true/u);
  assert.match(tabs, /tabBarHideOnKeyboard: true/u);
  assert.match(tabs, /animation: "none"/u);
  assert.match(tabs, /freezeOnBlur: false/u);
  for (const label of ["Wallet", "Activity", "Earn", "Control"]) {
    assert.match(
      tabs,
      new RegExp(`tabBarAccessibilityLabel: "${label} tab"`, "u"),
    );
  }
});

test("Control is a framed mobile ledger with every live management destination", () => {
  assert.match(control, /<WrenLedgerSection title=\{label\}>/u);
  assert.doesNotMatch(control, /Configuration/u);
  assert.match(
    control,
    /<ControlSection label="Wallet" rows=\{walletRows\} \/>/u,
  );
  assert.match(control, /<ControlSection label="Tools" rows=\{toolRows\} \/>/u);
  assert.match(
    control,
    /<ControlSection label="Support" rows=\{supportRows\} \/>/u,
  );
  for (const title of [
    "Accounts",
    "Contacts",
    "Connected apps",
    "Vaults",
    "Networks",
    "Tokens",
    "Inspector",
    "Settings",
    "About Wren",
  ]) {
    assert.equal(
      (control.match(new RegExp(`title: "${title}"`, "gu")) ?? []).length,
      1,
    );
  }
  assert.match(control, /<WrenIcon/u);
  assert.match(control, /<WrenListRow/u);
  assert.doesNotMatch(control, /heroTitle|\bImage\b|wrenBirdArtwork/u);
  assert.doesNotMatch(control, /fontSize: 25|backgroundMotionSeed/u);
  assert.doesNotMatch(control, /ControlTiles|ControlTile/u);
  assert.doesNotMatch(control, /headerAction=/u);
});

test("Settings uses the shared ledger and identifies the plaintext data boundary", () => {
  assert.match(settings, /<WrenListSection title="Privacy">/u);
  assert.match(settings, /<WrenListSection title="App">/u);
  assert.match(settings, /Not a wallet backup\./u);
  assert.doesNotMatch(settings, /\bAlert\b/u);
  assert.equal((settings.match(/showChevron/gu) ?? []).length, 6);
});

test("the unreachable generic recovery demo route stays removed", () => {
  assert.equal(existsSync("app/onboarding/security.tsx"), false);
});
