import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("privacy cover locks native authority before its OS-authentication release path", async () => {
  const source = await readFile(
    new URL("./AppPrivacyCover.tsx", import.meta.url),
    "utf8",
  );
  const lock = source.indexOf("nativeAuthorityCoordinator.lockForLifecycle()");
  const authenticate = source.indexOf("LocalAuthentication.authenticateAsync");
  const reconcile = source.indexOf(
    "refreshNativeSecretAccountAuthority(database)",
    authenticate,
  );
  const clear = source.indexOf("setCovered(false)", authenticate);
  assert.ok(lock >= 0);
  assert.ok(authenticate > lock);
  assert.ok(reconcile > authenticate);
  assert.ok(clear > reconcile);
  assert.match(source, /usePreventScreenCapture\("wren-privacy-cover"\)/u);
  assert.match(source, /const generation = boundaryGeneration\.current/u);
  assert.match(source, /generation === boundaryGeneration\.current/u);
  assert.match(source, /if \(!isCurrent\(\)\) return;/u);
  assert.match(source, /Wallet access could not be restored\./u);
  assert.match(source, /authenticationInFlight\.current/u);
  assert.match(source, /isProtectedNativePresentationActive\(\)/u);
  assert.match(source, /withProtectedNativePresentation/u);
  assert.match(source, /LocalAuthentication\.authenticateAsync/u);
  assert.match(source, /refreshLifecycle: false/u);
  assert.match(source, /disableDeviceFallback: false/u);
  assert.match(source, /queueMicrotask\(\(\) => \{/u);
  assert.match(source, /void unlock\(\);/u);
  assert.doesNotMatch(source, /hasHardwareAsync|isEnrolledAsync/u);
  assert.match(
    source,
    /importantForAccessibility=\{covered \? "no-hide-descendants" : "auto"\}/u,
  );
  assert.match(source, /const \[covered, setCovered\] = useState\(required\)/u);
  assert.doesNotMatch(source, /useAppPrivacyCoverPreference/u);
  assert.doesNotMatch(source, /accessibilityRole="alert"/u);
  assert.match(source, /accessibilityRole="header"/u);
});
