import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const consequentialRoutes = [
  "app/(tabs)/activity.tsx",
  "app/contacts/index.tsx",
  "app/contacts/[id].tsx",
  "app/networks/index.tsx",
  "app/networks/[chainId].tsx",
] as const;

test("consequential management choices use lifecycle-safe Wren review surfaces", () => {
  for (const path of consequentialRoutes) {
    const source = readFileSync(path, "utf8");
    assert.doesNotMatch(source, /\bAlert(?:\.alert)?\b/u, path);
    assert.match(source, /WrenReviewOverlay/u, path);
  }

  const activity = readFileSync(consequentialRoutes[0], "utf8");
  assert.match(activity, /It will not sign again/u);
  assert.match(activity, /does not remove on-chain history/u);
  assert.match(activity, /Removes eligible completed Activity/u);
  const timeline = readFileSync(
    "src/components/activity/ActivityTimelineList.tsx",
    "utf8",
  );
  assert.match(timeline, /Full transaction hash \$\{entry\.transactionHash\}/u);
  assert.match(timeline, /\.\.\.wrenTextStyles\.mono/u);

  const contacts = readFileSync(consequentialRoutes[1], "utf8");
  assert.match(contacts, /Plain-text export/u);
  assert.match(contacts, /Wren does not verify addresses/u);

  const endpoints = readFileSync(consequentialRoutes[4], "utf8");
  assert.match(endpoints, /The last verified configuration stays active/u);
  assert.match(endpoints, /Endpoints can see your IP address/u);
  assert.match(endpoints, /actionShelf=\{/u);
  assert.match(endpoints, /savedHealth\?\.endpointHealth\.find/u);
  assert.match(endpoints, /"Wrong network"/u);
  assert.match(
    endpoints,
    /endpointInputRefs\.current\.get\(focusId\)\?\.focus/u,
  );
});

test("review overlays restore focus to an exact launcher or stable editor target", () => {
  const assets = readFileSync("app/assets/[contractAddress].tsx", "utf8");
  const account = readFileSync("app/accounts/[id].tsx", "utf8");
  const contacts = readFileSync("app/contacts/index.tsx", "utf8");
  const contact = readFileSync("app/contacts/[id].tsx", "utf8");
  const networks = readFileSync("app/networks/index.tsx", "utf8");
  const activity = readFileSync("app/(tabs)/activity.tsx", "utf8");
  const screen = readFileSync(
    "src/components/activity/ActivityScreen.tsx",
    "utf8",
  );
  const timeline = readFileSync(
    "src/components/activity/ActivityTimelineList.tsx",
    "utf8",
  );
  const endpoints = readFileSync("app/networks/[chainId].tsx", "utf8");

  assert.match(assets, /restoreFocusRef=\{[\s\S]*removalLauncherRef/u);
  assert.match(contacts, /restoreFocusRef=\{exportLauncherRef\}/u);
  assert.match(contacts, /restoreFocusRef=\{importLauncherRef\}/u);
  assert.match(contact, /restoreFocusRef=\{deleteLauncherRef\}/u);
  assert.match(account, /restoreFocusRef=\{removalLauncherRef\}/u);
  assert.match(account, /restoreFocusRef=\{reviewLauncherRef\}/u);
  assert.match(networks, /deleteLauncherRefs\.current\.get\(chain\.id\)/u);
  assert.match(networks, /restoreFocusRef=\{deleteLauncherRef\}/u);
  assert.match(networks, /dismissRestoreFocusRef: addNetworkRef/u);
  assert.match(activity, /restoreFocusRef=\{retryLauncherRef\}/u);
  assert.match(activity, /restoreFocusRef=\{clearLauncherRef\}/u);
  assert.match(screen, /clearLauncherRef\.current/u);
  assert.match(screen, /WrenSelectionOption/u);
  assert.doesNotMatch(screen, /borderRadius: wrenRadii\.control/u);
  assert.match(timeline, /retryLauncherRef\.current/u);
  assert.match(
    endpoints,
    /<Text[\s\S]*ref=\{editorFocusRef\}[\s\S]*RPC endpoints/u,
  );
  assert.match(endpoints, /restoreFocusRef=\{editorFocusRef\}/u);
});

test("Earn presentation composes shared ledgers, notices, and controls", () => {
  const primitives = readFileSync(
    "src/components/earn/EarnPrimitives.tsx",
    "utf8",
  );
  const actions = readFileSync(
    "src/components/earn/EarnWorkflowActions.tsx",
    "utf8",
  );

  assert.match(primitives, /WrenLedgerSection/u);
  assert.match(primitives, /WrenFactRow/u);
  assert.match(primitives, /SharedWrenNotice/u);
  assert.match(primitives, /Full address \$\{selected\.address\}/u);
  assert.match(primitives, /<WrenListRow/u);
  assert.match(primitives, /subtitle=\{compactAddress\(selected\.address\)\}/u);
  assert.match(actions, /<WrenButton/u);
  assert.match(actions, /<WrenSelectionGroup/u);
  assert.match(actions, /<WrenSelectionOption/u);
  assert.doesNotMatch(
    actions,
    /One transaction per action|Base's extra Ethereum fee/u,
  );
});
