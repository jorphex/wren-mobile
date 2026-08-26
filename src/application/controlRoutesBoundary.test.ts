import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const contacts = readFileSync("app/contacts/index.tsx", "utf8");
const addContact = readFileSync("app/contacts/add.tsx", "utf8");
const contactDetail = readFileSync("app/contacts/[id].tsx", "utf8");
const networks = readFileSync("app/networks/index.tsx", "utf8");
const addNetwork = readFileSync("app/networks/add.tsx", "utf8");
const editNetwork = readFileSync("app/networks/[chainId].tsx", "utf8");
const networkMark = readFileSync(
  "src/components/networks/NetworkMark.tsx",
  "utf8",
);
const screen = readFileSync("src/components/WrenScreen.tsx", "utf8");
const emptyState = readFileSync("src/components/WrenEmptyState.tsx", "utf8");
const background = readFileSync("src/components/WrenBackground.tsx", "utf8");
const button = readFileSync("src/components/WrenButton.tsx", "utf8");
const input = readFileSync("src/components/WrenInput.tsx", "utf8");
const listRow = readFileSync("src/components/WrenListRow.tsx", "utf8");
const tokens = readFileSync("src/design/wren.ts", "utf8");
const tabs = readFileSync("app/(tabs)/_layout.tsx", "utf8");

test("Contacts use the approved ledger, empty art, and exact retry states", () => {
  assert.match(contacts, /WrenEmptyState/u);
  assert.match(contacts, /empty-contacts-v5\.png/u);
  assert.doesNotMatch(contacts, /emptyArtworkShift/u);
  assert.match(emptyState, /imageStyle\?: StyleProp<ImageStyle>/u);
  assert.match(emptyState, /largeText && styles\.largeTextImage/u);
  assert.match(contacts, /showChevron/u);
  assert.match(contacts, /refreshGeneration/u);
  assert.doesNotMatch(contacts, /Contact names are local labels/u);
  assert.doesNotMatch(contacts, /footer=\{/u);
  assert.doesNotMatch(contacts, /showChevron=\{false\}/u);
  assert.match(
    contacts,
    /search: \{ gap: wrenSpace\[2\], paddingBottom: wrenSpace\[4\] \}/u,
  );
  assert.match(contacts, /<WrenButton[\s\S]*?label="Add contact"/u);
  assert.match(contactDetail, /loadFailed/u);
  assert.match(contactDetail, /title="Contact unavailable"/u);
  assert.match(contactDetail, /onAction=\{\(\) => void load\(contactId\)\}/u);
});

test("Contact review cannot expose an enabled no-op back action", () => {
  assert.match(addContact, /backDisabled=\{busy\}/u);
  assert.match(screen, /accessibilityState=\{\{ disabled: backDisabled \}\}/u);
  assert.match(screen, /disabled=\{backDisabled\}/u);
});

test("shared route shells preserve the safe area without adding a second top band", () => {
  assert.match(screen, /header: \{[\s\S]*?minHeight: wrenTargets\.action,/u);
  assert.match(tokens, /action: 48,/u);
  assert.match(screen, /content: \{[\s\S]*?paddingTop: wrenSpace\[2\],/u);
  assert.match(screen, /tabContent: \{[\s\S]*?paddingTop: wrenSpace\[2\],/u);
});

test("shared primitives respect system motion, text scale, and accessible control contracts", () => {
  assert.match(tokens, /export function useWrenReducedMotion\(\): boolean/u);
  assert.match(tokens, /AccessibilityInfo\.isReduceMotionEnabled\(\)/u);
  assert.match(tokens, /"reduceMotionChanged"/u);
  assert.match(
    tokens,
    /const reduceMotionSubscribers = new Set<\(\) => void>\(\)/u,
  );
  assert.match(
    tokens,
    /if \(reduceMotionSubscribers\.size === 1\) beginReducedMotionObservation\(\);/u,
  );
  assert.match(tokens, /reduceMotionSubscription\?\.remove\(\)/u);
  assert.match(tokens, /useSyncExternalStore\(/u);
  assert.match(tokens, /page: 260,/u);
  assert.doesNotMatch(background, /useFocusEffect|Animated\.timing/u);
  assert.match(tabs, /animation: "none"/u);
  assert.match(tabs, /tabBarAllowFontScaling: true/u);
  assert.match(tabs, /fontScale >= wrenTextScale\.extraLarge/u);
  assert.match(button, /accessibilityRole="button"/u);
  assert.match(button, /minHeight: wrenTargets\.action/u);
  assert.match(listRow, /accessibilityRole = "button"/u);
  assert.match(listRow, /accessibilityRole=\{accessibilityRole\}/u);
  assert.match(listRow, /minHeight: wrenTargets\.action/u);
  assert.match(input, /accessibilityLabel=\{accessibilityLabel \?\? label\}/u);
  assert.match(
    input,
    /accessibilityHint=\{error \?\? accessibilityHint \?\? supportingText\}/u,
  );
  assert.match(
    input,
    /disabled: accessibilityState\?\.disabled \?\? !editable,/u,
  );
});

test("Network mutations and endpoint verification are synchronously fenced", () => {
  assert.match(networks, /mutationInFlight\.current/u);
  assert.match(networks, /action: "toggle" \| "delete"/u);
  assert.match(networks, /"Deleting…"/u);
  assert.match(networks, /<WrenSwitch/u);
  assert.match(addNetwork, /inFlight\.current/u);
  assert.match(addNetwork, /activeProbe\.current\?\.abort\(\)/u);
  assert.match(editNetwork, /verifyAndSaveChainEndpoints/u);
  assert.match(editNetwork, /probe\.current\?\.abort\(\)/u);
});

test("Networks retain grouped marks with immediate toggles and bounded delete actions", () => {
  assert.match(networks, /filter\(\(chain\) => !chain\.testnet\)/u);
  assert.match(networks, /filter\(\(chain\) => chain\.testnet\)/u);
  assert.match(networks, /BigInt\(left\.id\.slice/u);
  assert.match(networks, /Chain ID \{chain\.id\.slice/u);
  assert.doesNotMatch(networks, /Set as Home|Setting Home|Home network/u);
  assert.match(networks, /onCheckedChange=\{\(\) => commitToggle\(chain\)\}/u);
  assert.doesNotMatch(networks, /confirmLabel="Disable network"/u);
  assert.match(networks, /disabled=\{mutationBusy\}/u);
  assert.match(networks, /variant="secondary"/u);
  assert.match(networks, /style=\{styles\.secondaryAction\}/u);
  assert.doesNotMatch(networks, /footer=\{/u);
  assert.doesNotMatch(networks, /borderBottomWidth/u);
  assert.match(networkMark, /"eip155:1": "ethereum"/u);
  assert.match(networkMark, /"eip155:42161": "arbitrum"/u);
  assert.match(networkMark, /testnet[\s\S]*wrenColors\.chainTestnet/u);
});

test("Add network keeps validation local, actionable, and keyboard-safe", () => {
  assert.match(addNetwork, /fieldErrors\.chainNumber/u);
  assert.match(addNetwork, /fieldErrors\.rpcUrl/u);
  assert.match(addNetwork, /keyboardType="url"/u);
  assert.match(addNetwork, /autoCorrect=\{false\}/u);
  assert.match(addNetwork, /spellCheck=\{false\}/u);
  assert.match(addNetwork, /label="Verify and add network"/u);
  assert.match(addNetwork, /<WrenCheckbox/u);
  assert.match(addNetwork, /disabled=\{verifying\}/u);
});
