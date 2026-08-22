import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const watch = readFileSync("app/accounts/add-watch.tsx", "utf8");
const derive = readFileSync("app/accounts/derive.tsx", "utf8");
const accounts = readFileSync("app/accounts/index.tsx", "utf8");
const detail = readFileSync("app/accounts/[id].tsx", "utf8");
const home = readFileSync("app/(tabs)/index.tsx", "utf8");

test("returning Watch admission selects the saved account without rerunning admission", () => {
  assert.match(watch, /selectCurrentAccount/u);
  assert.match(watch, /nativeAuthorityCoordinator/u);
  assert.match(watch, /withdrawAllSessionsForCurrentAccount/u);
  assert.match(watch, /restoreCurrentAccount/u);
  assert.match(watch, /setPendingActivationId\(resolved\.account\.id\)/u);
  assert.match(watch, /activateSavedAccount\(resolved\.account\.id\)/u);
  assert.match(watch, /pendingActivationId\s*\? retryActivation\(\)/u);
  assert.match(watch, /router\.dismissTo\("\/"\)/u);
  assert.match(watch, /watch account was saved/u);
});

test("derived admission retains a saved account for activation retry", () => {
  assert.match(derive, /selectCurrentAccount/u);
  assert.match(derive, /nativeAuthorityCoordinator/u);
  assert.match(derive, /withdrawAllSessionsForCurrentAccount/u);
  assert.match(derive, /setPendingActivationId\(result\.account\.id\)/u);
  assert.match(derive, /activateSavedAccount\(result\.account\.id\)/u);
  assert.match(derive, /pendingActivationId \? retryActivation : derive/u);
  assert.match(derive, /router\.dismissTo\("\/"\)/u);
  assert.match(derive, /The account is saved/u);
  assert.doesNotMatch(derive, /params: \{ added: "1"/u);
});

test("completed account setup dismisses nested setup history with a direct-link fallback", () => {
  const add = readFileSync("app/accounts/add.tsx", "utf8");
  for (const route of [add, watch, derive]) {
    assert.match(route, /router\.dismissTo\("\/"\)/u);
    assert.doesNotMatch(route, /router\.replace\("\/"\)/u);
  }
});

test("Add account clears stale setup presentation from a focused durable empty read", () => {
  const add = readFileSync("app/accounts/add.tsx", "utf8");
  assert.match(add, /if \(accountId\) \{/u);
  assert.match(
    add,
    /else if \(!operationPending\.current && !navigationPending\) \{[\s\S]*?setPendingActivation\(undefined\);[\s\S]*?setError\(undefined\);/u,
  );
  assert.match(add, /isMnemonicGenerationFailure\(cause\)/u);
  assert.match(add, /Recovery phrase generation failed/u);
});

test("returning activation routes distinguish committed selection settlement", () => {
  const add = readFileSync("app/accounts/add.tsx", "utf8");
  for (const route of [add, watch, derive]) {
    assert.match(route, /AccountSelectionSettlementPendingError/u);
    assert.match(
      route,
      /Account selected\. Finish secure access to continue\./u,
    );
    assert.match(route, /Finish secure access/u);
    assert.match(route, /Finishing secure access…/u);
    assert.match(
      route,
      /await nativeAuthorityCoordinator\.waitForLifecycleLock\(\);[\s\S]*?AppState\.currentState !== "active"[\s\S]*?await selectCurrentAccount/u,
    );
  }
});

test("selection completed in background defers only terminal navigation", () => {
  const add = readFileSync("app/accounts/add.tsx", "utf8");
  for (const route of [add, watch, derive]) {
    assert.match(route, /const \[navigationPending, setNavigationPending\]/u);
    assert.match(route, /finishActivationNavigation/u);
    assert.match(
      route,
      /AppState\.addEventListener\("change", \(nextState\) => \{\s*if \(nextState === "active"\) resume\(\);/u,
    );
    assert.match(
      route,
      /Account selected\. Wallet will open when Wren is ready\./u,
    );
    const selectionStart = route.indexOf("await selectCurrentAccount(");
    const retryStart = route.indexOf("const retry", selectionStart);
    assert.ok(selectionStart >= 0);
    assert.ok(retryStart > selectionStart);
    const afterSelection = route.slice(selectionStart, retryStart);
    assert.match(afterSelection, /setNavigationPending\(true\)/u);
    assert.doesNotMatch(
      afterSelection,
      /throw new Error\("Account selection needs a foreground retry"\)/u,
    );
  }
  assert.match(watch, /navigationPending\s*\? "Opening Wallet"/u);
  assert.match(watch, /navigationPending\s*\? "pending"/u);
});

test("Home recovery resumes admission settlement without rerunning recovery", () => {
  assert.match(home, /pendingRecoveryActivation/u);
  assert.match(home, /PendingAccountActivationRequiredError/u);
  assert.match(home, /AccountSelectionSettlementPendingError/u);
  assert.match(home, /nativeAuthorityCoordinator\.waitForLifecycleLock\(\)/u);
  assert.match(home, /Account selected\. Finish secure access to continue\./u);
  assert.match(home, /Finish secure access/u);
  assert.match(
    home,
    /if \(!activation\) \{[\s\S]*?recoverInterruptedSecretAccount/u,
  );
});

test("Accounts retries reads and keeps detail separate from explicit authority selection", () => {
  assert.match(accounts, /actionLabel="Try again"/u);
  assert.match(accounts, /onAction=\{registry\.refresh\}/u);
  assert.match(accounts, /Opens account details and controls/u);
  assert.match(accounts, /pathname: "\/accounts\/\[id\]"/u);
  assert.doesNotMatch(accounts, /selectCurrentAccount/u);
  assert.match(detail, /selectCurrentAccount/u);
  assert.match(detail, /nativeAuthorityCoordinator/u);
  assert.match(detail, /withdrawAllSessionsForCurrentAccount/u);
  assert.match(detail, /restoreCurrentAccount/u);
  assert.match(detail, /: "Use this account"/u);
  assert.match(detail, /Switches the wallet and disconnects connected apps/u);
  assert.match(detail, /PendingAccountActivationRequiredError/u);
  assert.match(
    detail,
    /Finish selecting the saved account before using another account\./u,
  );
});

test("Account detail keeps its last exact account visible during same-route refresh", () => {
  assert.match(detail, /const loadedAccountId = useRef/u);
  assert.match(
    detail,
    /const identityChanged = loadedAccountId\.current !== accountId/u,
  );
  assert.match(
    detail,
    /if \(identityChanged\) \{\s*setDetail\(undefined\);\s*setLoading\(true\);/u,
  );
  assert.match(detail, /if \(identityChanged\) setDetail\(undefined\)/u);
  assert.doesNotMatch(
    detail,
    /const load = useCallback\(async \(\) => \{\s*setDetail\(undefined\)/u,
  );
});

test("manual selection presents committed settlement as a settlement-only retry", () => {
  for (const route of [home, detail]) {
    assert.match(route, /AccountSelectionSettlementPendingError/u);
    assert.match(route, /Finish secure access/u);
    assert.match(
      route,
      /The account changed, but secure access still needs to finish\./u,
    );
  }
  assert.match(home, /pendingAccountSettlementId !== accountId/u);
  assert.match(detail, /selectionSettlementPending/u);
});
