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

test("native Send admits Wren Receive value requests while token Send stays address-only", async () => {
  const source = await readFile(
    new URL("../../../app/send/index.tsx", import.meta.url),
    "utf8",
  );
  assert.match(source, /parseAddressQr\(data, "native-payment"\)/u);
  assert.match(source, /<SendAddressScanner\s+acceptsNativeAmount/u);
  assert.match(
    source,
    /scanned\.nativeValueBaseUnits[\s\S]*formatBaseUnits\([\s\S]*publicState\.chain\.nativeCurrency\.decimals/u,
  );
  assert.match(source, /parseAddressQr\(result\.data\)/u);
});

test("native sending keeps the editable choices compact without removing recipient evidence", async () => {
  const source = await readFile(sendComposer, "utf8");
  assert.match(source, /function ResolvedRecipient/u);
  assert.match(source, /accessibilityLiveRegion="polite"/u);
  assert.match(source, /label="Max"/u);
  assert.doesNotMatch(source, /label="Use Max"/u);
  assert.match(source, /recipientActions: \{ flexDirection: "row"/u);
  assert.doesNotMatch(source, /recipientActionsLargeText/u);
  assert.match(source, /<WrenFormSection title="From">/u);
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

test("recipient picker includes every live Wren account without changing Send authority", async () => {
  const [route, composer] = await Promise.all([
    readFile(sendRoute, "utf8"),
    readFile(sendComposer, "utf8"),
  ]);
  assert.match(route, /accounts: accountRegistry\.accounts/u);
  assert.match(route, /accountDisplayLabels\(/u);
  assert.match(route, /accountLabels=\{publicState\.accountLabels\}/u);
  assert.match(route, /accounts=\{publicState\.accounts\}/u);
  assert.match(route, /onChooseAccount=\{\(account\) => \{/u);
  assert.match(route, /setManualRecipient\(account\.address\)/u);
  assert.match(route, /setRecipient\(account\.address\)/u);
  assert.match(composer, /title="Choose recipient"/u);
  assert.match(composer, /label="Search accounts and contacts"/u);
  assert.match(composer, /"Wren accounts"/u);
  assert.doesNotMatch(composer, /title="Saved contacts"/u);
});
