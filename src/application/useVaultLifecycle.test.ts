import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("vault lifecycle does not clear authority owned by a protected native presenter", async () => {
  const source = await readFile(
    new URL("./useVaultLifecycle.ts", import.meta.url),
    "utf8",
  );
  const appStateHandler = source.indexOf(
    'AppState.addEventListener("change", (nextState)',
  );
  const protectedActive = source.indexOf(
    "if (isProtectedNativePresentationActive())",
    appStateHandler,
  );
  const waitForSettlement = source.indexOf(
    "waitForProtectedNativePresentations()",
    protectedActive,
  );
  const protectedInactive = source.indexOf(
    "if (isProtectedNativePresentationActive())",
    waitForSettlement,
  );
  const lifecycleLock = source.indexOf(
    "nativeAuthorityCoordinator.lockForLifecycle()",
    protectedInactive,
  );

  assert.ok(appStateHandler >= 0);
  assert.ok(protectedActive > appStateHandler);
  assert.ok(waitForSettlement > protectedActive);
  assert.ok(protectedInactive > waitForSettlement);
  assert.ok(lifecycleLock > protectedInactive);
  assert.match(source, /resumeGeneration === generation/u);
  assert.match(source, /shouldRefresh &&/u);
});
