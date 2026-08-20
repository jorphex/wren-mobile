import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const detail = readFileSync("app/accounts/[id].tsx", "utf8");
const button = readFileSync("src/components/WrenButton.tsx", "utf8");

test("watch-only account detail states its capability and uses the shared add-account route fence", () => {
  assert.match(detail, /Watch-only account\. It can't sign or send\./u);
  assert.match(detail, /label="Add an account you control"/u);
  assert.match(detail, /navigateOnce\("\/accounts\/add"\)/u);
  assert.doesNotMatch(detail, /ensResolution|save.*Ens|explorerUrl|openURL/u);
});

test("account detail copies the full address with an accessible bounded confirmation", () => {
  assert.match(detail, /import \* as Clipboard from "expo-clipboard"/u);
  assert.match(
    detail,
    /Clipboard\.setStringAsync\(detail\.account\.address\)/u,
  );
  assert.match(detail, /accessibilityHint="Copies the full public address"/u);
  assert.match(
    detail,
    /addressCopied \? "Address copied" : "Copy full address"/u,
  );
  assert.match(
    detail,
    /AccessibilityInfo\.announceForAccessibility\("Address copied"\)/u,
  );
  assert.equal(detail.includes("}, 1_800);"), true);
  assert.match(detail, /clearTimeout\(copyFeedbackTimer\.current\)/u);
  assert.match(button, /minHeight: wrenTargets\.action/u);
});
