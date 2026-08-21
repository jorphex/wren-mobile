import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const hook = readFileSync("src/application/useWalletConnect.ts", "utf8");
const control = readFileSync("app/(tabs)/control.tsx", "utf8");
const home = readFileSync("app/(tabs)/index.tsx", "utf8");

test("WalletConnect presents coarse errors for the exact failed action", () => {
  for (const message of [
    "Could not pair this app.",
    "Could not approve this connection.",
    "Could not reject this connection.",
    "Could not disconnect connected apps.",
    "Could not disconnect this app.",
  ]) {
    assert.match(hook, new RegExp(message.replaceAll(".", "\\."), "u"));
  }
  assert.doesNotMatch(hook, /WalletConnect action failed/u);
  assert.match(hook, /presentWalletConnectRequester\(review\.requester\)/u);
});

test("Control has one connected-apps entry that opens the existing surface", () => {
  assert.equal((control.match(/title: "Connected apps"/gu) ?? []).length, 1);
  assert.doesNotMatch(control, /title: "WalletConnect"/u);
  assert.match(control, /params: \{ sheet: "connections" \}/u);
  assert.match(control, /title="Control"/u);
  assert.match(control, /accessibilityHint=\{`Opens \$\{row\.title\}`\}/u);
  assert.match(control, /divided=\{index < rows\.length - 1\}/u);
  assert.match(control, /showChevron/u);
});

test("Home sanitizes proposal identity and scopes consent to later reviews", () => {
  assert.match(home, /presentWalletConnectProposal\(proposal\)/u);
  assert.doesNotMatch(home, />\{proposal\.(?:name|url|description)\}</u);
  assert.doesNotMatch(home, /Connection request from \$\{proposal\.name\}/u);
  assert.match(
    home,
    /Wren will still ask before every signature or transaction\./u,
  );
});
