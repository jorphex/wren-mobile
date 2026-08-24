import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";

const sendRoute = fileURLToPath(
  new URL("../../../app/send/index.tsx", import.meta.url),
);
const sendComposer = fileURLToPath(
  new URL("./SendComposer.tsx", import.meta.url),
);
const recentSuggestions = fileURLToPath(
  new URL("../recipients/RecentRecipientSuggestions.tsx", import.meta.url),
);

test("recipient scanner rejects callbacks from a closing or inactive generation", async () => {
  const source = await readFile(sendRoute, "utf8");
  const close = source.slice(
    source.indexOf("const closeScanner"),
    source.indexOf("const openScanner"),
  );
  assert.match(close, /scanGeneration\.current \+= 1;/u);
  assert.match(close, /scanConsumed\.current = true;/u);
  const receive = source.slice(
    source.indexOf("const processScan"),
    source.indexOf("if \(publicError\)"),
  );
  assert.match(receive, /generation !== scanGeneration\.current/u);
  assert.match(receive, /!scanOpen/u);
  assert.match(receive, /!focused\.current/u);
  assert.match(receive, /AppState\.currentState !== "active"/u);
  assert.match(source, /processScan\(result\.data, renderedScanGeneration\)/u);
});

test("token-unavailable routes start no native balance read", async () => {
  const source = await readFile(sendRoute, "utf8");
  assert.match(
    source,
    /useNativeBalance\([\s\S]*Boolean\(publicState\) && routeAsset\.kind === "native",[\s\S]*\);/u,
  );
});

test("recipient scanner restores accessibility focus to its launcher", async () => {
  const source = await readFile(sendComposer, "utf8");
  assert.match(source, /ref=\{scannerActionRef\}/u);
  assert.match(
    source,
    /if \(props\.scannerOpen\)[\s\S]*scannerWasOpen\.current = true/u,
  );
  assert.match(
    source,
    /findNodeHandle\(scannerActionRef\.current\)[\s\S]*AccessibilityInfo\.setAccessibilityFocus/u,
  );
});

test("native sending keeps the editable choices compact without removing recipient evidence", async () => {
  const source = await readFile(sendComposer, "utf8");
  assert.match(source, /function ResolvedRecipient/u);
  assert.match(source, /accessibilityLiveRegion="polite"/u);
  assert.match(source, /label="Max"/u);
  assert.doesNotMatch(source, /label="Use Max"/u);
  assert.match(source, /recipientActions: \{ flexDirection: "row"/u);
  assert.doesNotMatch(source, /recipientActionsLargeText/u);
  assert.match(source, /<Field label="Sending with">/u);
  assert.match(source, /compactAddress\(props\.signer\.address\)/u);
  assert.match(source, /compactAddress\(address\)/u);
  assert.match(source, /style=\{styles\.authorityAddress\}/u);
  assert.match(source, /Keyboard\.addListener\("keyboardDidHide"/u);
  assert.match(source, /recipientRef\.current\?\.blur\(\)/u);
  assert.match(source, /amountRef\.current\?\.blur\(\)/u);
  assert.match(source, /setRecipientSelection\(\{ start: 0, end: 0 \}\)/u);
  assert.match(source, /selection=\{recipientSelection\}/u);
});

test("recent recipient choices keep the shared action target", async () => {
  const source = await readFile(recentSuggestions, "utf8");
  assert.match(source, /minHeight: wrenTargets\.action/u);
});
