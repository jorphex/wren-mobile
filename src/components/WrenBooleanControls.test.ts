import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("shared boolean controls expose native roles, checked state, and action targets", async () => {
  const [switchSource, checkboxSource] = await Promise.all([
    readFile(new URL("./WrenSwitch.tsx", import.meta.url), "utf8"),
    readFile(new URL("./WrenCheckbox.tsx", import.meta.url), "utf8"),
  ]);

  assert.match(switchSource, /accessibilityRole="switch"/u);
  assert.match(switchSource, /accessibilityState=\{\{ checked, disabled \}\}/u);
  assert.match(switchSource, /width: WREN_SWITCH_GEOMETRY\.width/u);
  assert.match(switchSource, /wrenSwitchThumbTravel\(\)/u);
  assert.match(switchSource, /backgroundColor: wrenColors\.moss/u);
  assert.match(switchSource, /useWrenReducedMotion\(\)/u);
  assert.match(switchSource, /progress\.setValue\(checked \? 1 : 0\)/u);
  assert.match(switchSource, /actionInFlight\.current/u);

  assert.match(checkboxSource, /accessibilityRole="checkbox"/u);
  assert.match(
    checkboxSource,
    /accessibilityState=\{\{ checked, disabled \}\}/u,
  );
  assert.match(checkboxSource, /minHeight: wrenTargets\.action/u);
  assert.match(checkboxSource, /actionInFlight\.current/u);
});

test("settings use true switches and give a blocked notification permission a system path", async () => {
  const [settings, notifications, about, rootLayout] = await Promise.all([
    readFile(new URL("../../app/settings/index.tsx", import.meta.url), "utf8"),
    readFile(
      new URL("../../app/settings/notifications.tsx", import.meta.url),
      "utf8",
    ),
    readFile(new URL("../../app/settings/about.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/_layout.tsx", import.meta.url), "utf8"),
  ]);

  assert.match(settings, /<WrenSwitch/u);
  assert.doesNotMatch(settings, /\? "On" : "Off"/u);
  assert.match(settings, /Privacy cover was not changed\./u);
  assert.match(settings, /accessibilityLiveRegion: "polite" as const/u);
  assert.match(notifications, /<WrenSwitch/u);
  assert.match(notifications, /label="Open system settings"/u);
  assert.match(notifications, /Background checks are best effort/u);
  assert.match(notifications, /Alerts contain no wallet details, sound, or/u);
  assert.match(notifications, /may run for up to 30 days/u);
  assert.doesNotMatch(notifications, /Privacy-preserving status only/u);
  assert.doesNotMatch(notifications, /Bounded local evidence/u);
  assert.match(
    notifications,
    /permissionIssue === "blocked" \|\| permissionIssue === "declined"/u,
  );
  assert.match(about, /Use test funds only/u);
  assert.match(about, /accessibilityRole="link"/u);
  assert.match(about, /https:\/\/github\.com\/jorphex\/wren-mobile/u);
  assert.match(rootLayout, /<QualificationStatusMarker \/>/u);
  assert.match(rootLayout, /\{ height: insets\.top \}/u);
  assert.match(rootLayout, /position: "absolute"/u);
  assert.match(rootLayout, />\s*TEST FUNDS\s*</u);
  assert.match(rootLayout, /fontSize: 12/u);
  assert.doesNotMatch(rootLayout, /qualificationSafeArea/u);
});
