import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const hook = readFileSync("src/application/useWalletConnect.ts", "utf8");
const control = readFileSync("app/(tabs)/control.tsx", "utf8");
const home = readFileSync("app/(tabs)/index.tsx", "utf8");
const homeWalletConnectPresenter = readFileSync(
  "src/components/home/HomeWalletConnectPresenter.tsx",
  "utf8",
);
const provider = readFileSync(
  "src/components/walletConnect/WalletConnectProvider.tsx",
  "utf8",
);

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
  assert.match(hook, /WALLETCONNECT_SAFE_REVIEW_SETTLEMENT_MESSAGE/u);
  assert.match(hook, /if \(!approved\) retainFailedSafeMethodReview/u);
  assert.match(hook, /if \(!rejected\) retainFailedSafeMethodReview/u);
  assert.match(hook, /presentWalletConnectRequester\(review\.requester\)/u);
});

test("Control has one connected-apps entry that opens the existing surface", () => {
  assert.equal((control.match(/title: "Connected apps"/gu) ?? []).length, 1);
  assert.doesNotMatch(control, /title: "WalletConnect"/u);
  assert.match(control, /params: \{ sheet: "connections" \}/u);
  assert.match(control, /title="Control"/u);
  assert.doesNotMatch(
    control,
    /accessibilityHint=\{`Opens \$\{row\.title\}`\}/u,
  );
  assert.doesNotMatch(control, /divided=/u);
  assert.match(control, /showChevron/u);
});

test("Home sanitizes proposal identity and scopes consent to later reviews", () => {
  assert.match(home, /presentWalletConnectProposal\(proposal\)/u);
  assert.match(
    homeWalletConnectPresenter,
    /presentWalletConnectProposal\(proposal\)/u,
  );
  assert.doesNotMatch(
    `${home}\n${homeWalletConnectPresenter}`,
    />\{proposal\.(?:name|url|description)\}</u,
  );
  assert.doesNotMatch(home, /Connection request from \$\{proposal\.name\}/u);
  assert.match(
    homeWalletConnectPresenter,
    /Wren will still review every signature and transaction\./u,
  );
});

test("the coordinator activates V3 only through the route-independent safety composition", () => {
  assert.match(
    provider,
    /const canSignEip712V3 =\s*qualifiedVault && vaultStatus\.canSignEip712V3 === true/u,
  );
  assert.match(hook, /qualificationBuild !== true/u);
  assert.match(hook, /nativeVault\.cancelEip712V3\(identity\)/u);
  assert.match(hook, /createQualifiedWalletConnectSafetyRuntime/u);
  assert.match(hook, /safetyRuntime\.current/u);
  assert.match(provider, /WalletConnectSafetyPresenter/u);
  assert.match(provider, /proposalAuthority/u);
  assert.match(provider, /authorityRevision\.current \+= 1/u);
  assert.match(provider, /authority\.account\.address/u);
  assert.match(provider, /Watch account/u);
  assert.match(provider, /Local wallet/u);
});

test("WalletConnect admits every enabled chain and rechecks exact-chain writes", () => {
  assert.match(
    provider,
    /const admissibleChains =[\s\S]*authority\.supportedChains/u,
  );
  assert.doesNotMatch(provider, /filter\(isWalletCallNativeSupportedChain\)/u);
  assert.match(provider, /admissibleChains\.length > 0/u);
});

test("Home presents the provider-owned existing-chain switch grant", () => {
  assert.match(
    provider,
    /const canManageWalletChains =\s+qualificationBuild &&\s+\(canSignNativeTransfer \|\| canSignContractCall\);/u,
  );
  assert.match(provider, /canManageWalletChains,/u);
  assert.match(
    provider,
    /supportedSessionMethods\([\s\S]*canManageWalletChains,/u,
  );
  assert.match(home, /proposalAuthority=\{walletConnectAuthority\}/u);
  assert.match(home, /walletConnect\.approveProposal\(proposalId, expected\)/u);
  assert.doesNotMatch(home, /supportedSessionMethods\(/u);
});

test("Home disconnect reviews retain the exact pressed control for focus restoration", () => {
  assert.match(
    homeWalletConnectPresenter,
    /ref=\{disconnectAllLauncher\}[\s\S]*onPress=\{\(\) => onDisconnectAll\(disconnectAllLauncher\)\}/u,
  );
  assert.match(
    homeWalletConnectPresenter,
    /ref=\{disconnectLauncher\}[\s\S]*onPress=\{\(\) => onDisconnect\(disconnectLauncher\)\}/u,
  );
  assert.match(home, /setDisconnectReview\(\{ kind: "all", launcher \}\)/u);
  assert.match(home, /restoreFocusRef=\{disconnectRestoreTarget\}/u);
  assert.match(home, /dismissRestoreFocusRef: disconnectStatusTarget/u);
  assert.match(home, /AccessibilityInfo\.announceForAccessibility\(status\)/u);
  assert.match(homeWalletConnectPresenter, /Connection updated/u);
});
