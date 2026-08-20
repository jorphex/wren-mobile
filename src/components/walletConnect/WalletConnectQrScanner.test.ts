import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = readFileSync(
  "src/components/walletConnect/WalletConnectQrScanner.tsx",
  "utf8",
);
const cameraSource = readFileSync(
  "src/components/WrenCameraScanner.tsx",
  "utf8",
);
const buttonSource = readFileSync("src/components/WrenButton.tsx", "utf8");
const designSource = readFileSync("src/design/wren.ts", "utf8");

test("scanner delegates one QR-only back camera to the shared focused foreground shell", () => {
  assert.match(source, /<WrenCameraScanner/u);
  assert.match(source, /onLifecycleInactive=\{resetScan\}/u);
  assert.match(source, /const cameraActive = scanState === "idle"/u);
  assert.match(source, /paused=\{!cameraActive\}/u);
  assert.match(source, /pausedLabel="Connecting…"/u);
  assert.match(
    cameraSource,
    /const active = visible && focused && foreground/u,
  );
  assert.match(cameraSource, /if \(!active\) return null/u);
  assert.match(cameraSource, /barcodeTypes: \["qr"\]/u);
  assert.match(cameraSource, /facing="back"/u);
  assert.match(cameraSource, /AppState\.addEventListener\("change"/u);
  assert.match(
    cameraSource,
    /lifecycle\.current\.generation !== previewGeneration/u,
  );
  assert.match(
    source,
    /useEffect\(\(\) => \(\) => scanGate\.current\.reset\(\), \[\]\)/u,
  );
});

test("scanner has explicit permission, failure, and accessible action states", () => {
  assert.match(cameraSource, /useCameraPermissions\(\)/u);
  assert.match(cameraSource, /Checking camera access/u);
  assert.match(cameraSource, /Camera access is off/u);
  assert.match(cameraSource, /Allow camera/u);
  assert.match(cameraSource, /useWrenReducedMotion/u);
  assert.match(source, /accessibilityRole="alert"/u);
  assert.match(source, /<WrenButton/u);
  assert.match(buttonSource, /minHeight: wrenTargets\.action/u);
  assert.match(designSource, /action: 48/u);
  assert.doesNotMatch(source, /console\./u);
  assert.doesNotMatch(source, /AsyncStorage|SecureStore/u);
  assert.match(source, /Couldn't connect\. Check the code and try again\./u);
});
