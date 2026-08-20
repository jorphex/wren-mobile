import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = readFileSync(
  "src/components/walletConnect/WalletConnectQrScanner.tsx",
  "utf8",
);
const buttonSource = readFileSync("src/components/WrenButton.tsx", "utf8");
const designSource = readFileSync("src/design/wren.ts", "utf8");

test("scanner mounts one QR-only back camera only while visible, focused, and foregrounded", () => {
  assert.match(source, /const active = visible && focused && foreground/u);
  assert.match(source, /if \(!active\) return null/u);
  assert.match(source, /<ActiveWalletConnectQrScanner/u);
  assert.match(source, /const cameraActive = scanState === "idle"/u);
  assert.match(source, /cameraActive \? \([\s\S]*?<CameraView/u);
  assert.match(source, /barcodeTypes: \["qr"\]/u);
  assert.match(source, /facing="back"/u);
  assert.match(source, /AppState\.addEventListener\("change"/u);
  assert.match(
    source,
    /useEffect\(\(\) => \(\) => scanGate\.current\.reset\(\), \[\]\)/u,
  );
});

test("scanner has explicit permission, failure, and accessible action states", () => {
  assert.match(source, /useCameraPermissions\(\)/u);
  assert.match(source, /Checking camera access/u);
  assert.match(source, /Camera access is off/u);
  assert.match(source, /Allow camera/u);
  assert.match(source, /accessibilityRole="alert"/u);
  assert.match(source, /<WrenButton/u);
  assert.match(buttonSource, /minHeight: wrenTargets\.action/u);
  assert.match(designSource, /action: 48/u);
  assert.doesNotMatch(source, /console\./u);
  assert.doesNotMatch(source, /AsyncStorage|SecureStore/u);
});
