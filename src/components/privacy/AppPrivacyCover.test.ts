import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("privacy cover locks native authority before its OS-authentication release path", async () => {
  const source = await readFile(
    new URL("./AppPrivacyCover.tsx", import.meta.url),
    "utf8",
  );
  const lock = source.indexOf("nativeAuthorityCoordinator.lockAndInvalidate()");
  const authenticate = source.indexOf("LocalAuthentication.authenticateAsync");
  const clear = source.indexOf("setCovered(false)", authenticate);
  assert.ok(lock >= 0);
  assert.ok(authenticate > lock);
  assert.ok(clear > authenticate);
  assert.match(source, /usePreventScreenCapture\("wren-privacy-cover"\)/u);
  assert.match(source, /const generation = boundaryGeneration\.current/u);
  assert.match(source, /generation === boundaryGeneration\.current/u);
  assert.match(source, /if \(!isCurrent\(\)\) return;/u);
  assert.match(source, /LocalAuthentication\.cancelAuthenticate\(\)/u);
  assert.doesNotMatch(source, /hasHardwareAsync|isEnrolledAsync/u);
  assert.match(
    source,
    /importantForAccessibility=\{covered \? "no-hide-descendants" : "auto"\}/u,
  );
  assert.match(source, /const preferenceRef = useRef\(true\)/u);
  assert.match(source, /const \[covered, setCovered\] = useState\(true\)/u);
  assert.doesNotMatch(source, /accessibilityRole="alert"/u);
  assert.match(source, /accessibilityRole="header"/u);

  const preferenceSource = await readFile(
    new URL("./useAppPrivacyCoverPreference.ts", import.meta.url),
    "utf8",
  );
  const enableAuthentication = preferenceSource.indexOf(
    "LocalAuthentication.authenticateAsync",
  );
  const persistPreference = preferenceSource.indexOf(
    "setAppPrivacyCoverPreference(",
    enableAuthentication,
  );
  assert.ok(enableAuthentication >= 0);
  assert.ok(persistPreference > enableAuthentication);
});
