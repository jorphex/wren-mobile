import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const route = readFileSync("app/accounts/derive.tsx", "utf8");
const accountDetail = readFileSync("app/accounts/[id].tsx", "utf8");
const vaultDetail = readFileSync("app/vaults/[vaultId].tsx", "utf8");
const rootLayout = readFileSync("app/_layout.tsx", "utf8");
const accounts = readFileSync("app/accounts/index.tsx", "utf8");

test("disabled derived-account route returns its boundary before mounting vault/database hooks", () => {
  assert.ok(
    route.indexOf("if (WrenVaultModule.qualificationBuild !== true)") <
      route.indexOf("return <EnabledDeriveAccountScreen />"),
  );
  assert.ok(
    route.indexOf("function EnabledDeriveAccountScreen()") <
      route.indexOf("const database = useSQLiteContext()"),
  );
  assert.ok(
    route.indexOf("return <DerivationUnavailableScreen />") <
      route.indexOf("function EnabledDeriveAccountScreen()"),
  );
  assert.match(route, /kind="empty"/u);
  assert.match(
    route,
    /const snapshot = await readActiveSeedVaultDerivationSnapshot/u,
  );
  assert.match(route, /deriveSeedAccountInVault\(database/u);
  assert.doesNotMatch(route, /deriveAdmittedSeedAccount/u);
});

test("derived-account route waits for live vault capability and retains its durable mutation flight", () => {
  assert.ok(
    route.indexOf("if (!nativeAvailable || !derivationAvailable)") <
      route.indexOf(
        "const snapshot = await readActiveSeedVaultDerivationSnapshot",
      ),
  );
  assert.match(route, /useVaultLifecycle\(database\)/u);
  assert.match(route, /title="Add another account"/u);
  assert.match(
    route,
    /subtitle="Add another address from this recovery phrase\."/u,
  );
  assert.match(route, /leaveFlight\.run/u);
  assert.match(route, /mutationPending\.current = true/u);
  assert.match(route, /mutationPending\.current = false/u);
  assert.doesNotMatch(route, /deriveFlight\.release\(\)/u);
  assert.match(route, /AppState\.currentState !== "active"\) return/u);
  assert.match(rootLayout, /<Stack\.Protected guard=\{returning\}>/u);
  assert.match(rootLayout, /<Stack\.Screen name="accounts"/u);
});

test("empty-vault presentation failure cannot withdraw pending deletion evidence", () => {
  assert.doesNotMatch(accounts, /Promise\.all/u);
  assert.match(accounts, /void listPendingVaultDeletions\(database\)/u);
  assert.match(accounts, /void listManagedVaultAccountSnapshots\(database\)/u);
  assert.match(accounts, /vaultPresentationGeneration/u);
  assert.match(accounts, /if \(canPublish\(\)\) setPendingVaults\(pending\)/u);
  assert.doesNotMatch(accounts, /setPendingVaults\(\[\]\)/u);
  assert.match(accounts, /if \(canPublish\(\)\) setEmptySeedVaults\(\[\]\)/u);
});

test("derived-account route keeps the bounded picker and reviewed copy", () => {
  assert.match(route, /accountNumber <= MIN_SEED_ACCOUNT_NUMBER/u);
  assert.match(route, /accountNumber >= MAX_SEED_ACCOUNT_NUMBER/u);
  assert.match(route, /label="View account"/u);
  assert.match(route, /navigateOnce\(\{/u);
  assert.match(route, /Derivation path/u);
  assert.match(route, /Add another address from this recovery phrase\./u);
  assert.doesNotMatch(
    route,
    /Derive the next account from this recovery phrase\./u,
  );
  assert.match(route, /accessibilityLabel="Previous account number"/u);
  assert.match(route, /accessibilityLabel="Next account number"/u);
  assert.match(route, /inputMode="numeric"/u);
  assert.match(route, /selectTextOnFocus/u);
  assert.match(route, /editAccountNumber/u);
  assert.match(
    route,
    /setAccountNumberDraft\(String\(accountNumber\)\);\s*setState\(\{\s*phase: "ready"/u,
  );
  assert.match(route, /accessibilityLiveRegion="polite"/u);
  assert.doesNotMatch(
    route,
    /AccessibilityInfo\.announceForAccessibility\("Account added"\)/u,
  );
  assert.match(
    accountDetail,
    /AccessibilityInfo\.announceForAccessibility\("Account added"\)/u,
  );
  assert.match(route, /Account could not be added/u);
  assert.match(route, /Nothing was changed\./u);
  assert.match(route, /usedAccountNumbers/u);
  assert.match(route, /Already added/u);
  assert.match(
    route,
    /disabled=\{\s*!pendingActivationId &&\s*\(accountNumberAlreadyAdded/u,
  );
  assert.doesNotMatch(route, /mnemonic|private key/u);
});

test("only live seed-vault affordances can navigate to derivation", () => {
  for (const source of [accountDetail, vaultDetail]) {
    assert.match(source, /canDeriveSeedAccounts\(vaultLifecycle\.status\)/u);
    assert.match(source, /canStoreSecrets/u);
    assert.match(source, /Add another account/u);
  }
});

test("vault settings keep protected recovery and account actions compact and distinct from deletion", () => {
  assert.match(vaultDetail, /<WrenListSection title="Backup and recovery">/u);
  assert.match(vaultDetail, /<WrenListSection title="Accounts">/u);
  assert.match(vaultDetail, /<WrenListRow/u);
  assert.match(vaultDetail, /Opens a protected, timed secret view/u);
  assert.match(vaultDetail, /<WrenFormSection title="Delete vault">/u);
  assert.doesNotMatch(
    vaultDetail,
    /Funds stay on-chain|This cannot be undone/u,
  );
  assert.match(vaultDetail, /compactAddress\(account\.address\)/u);
  assert.doesNotMatch(vaultDetail, /Accounts on this device/u);
  assert.doesNotMatch(vaultDetail, /recoverySection/u);
  assert.doesNotMatch(vaultDetail, /deriveSection/u);
});

test("vault settings keep the React tree stable while native protected presenters attach", () => {
  assert.match(
    vaultDetail,
    /const protectedAction = useRef<"reveal" \| "deletion" \| undefined>/u,
  );
  assert.match(
    vaultDetail,
    /if \(protectedAction\.current && !allowNavigation\.current\)/u,
  );
  assert.match(vaultDetail, /protectedAction\.current = "deletion"/u);
  assert.match(vaultDetail, /protectedAction\.current = "reveal"/u);
  assert.doesNotMatch(vaultDetail, /setRevealBusy|setDeletionBusy/u);
  assert.doesNotMatch(vaultDetail, /busy=\{deletionBusy\}/u);
  assert.match(vaultDetail, /createDeferredAccountRegistryNotification/u);
  assert.match(vaultDetail, /deferNativeStatusPublication: true/u);
  assert.match(
    vaultDetail,
    /nativeAuthorityCoordinator\.publishStatusChanged\(\)/u,
  );
  assert.match(vaultDetail, /requestIdleCallback\(\s*\(\) => \{/u);
  assert.match(vaultDetail, /router\.dismissTo\("\/control"\)/u);
  assert.match(vaultDetail, /\}, wrenMotion\.page\)/u);
  assert.match(
    vaultDetail,
    /PROTECTED_ACTION_SETTLEMENT_MILLIS = wrenMotion\.page \+ wrenMotion\.fast/u,
  );
  assert.match(vaultDetail, /await settleProtectedPresenter\(\)/u);
});
