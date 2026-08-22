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
const presenterSource = readFileSync(
  "src/components/home/HomeWalletConnectPresenter.tsx",
  "utf8",
);
const sheetSource = readFileSync("src/components/WrenSheet.tsx", "utf8");
const homeSource = readFileSync("app/(tabs)/index.tsx", "utf8");
const hookSource = readFileSync("src/application/useWalletConnect.ts", "utf8");

test("scanner delegates one QR-only back camera to the shared focused foreground shell", () => {
  assert.match(source, /<WrenCameraScanner/u);
  assert.match(source, /onLifecycleInactive=\{resetScan\}/u);
  assert.match(source, /const cameraActive = scanState === "idle"/u);
  assert.match(source, /paused=\{!cameraActive\}/u);
  assert.match(source, /scanState === "pairing"/u);
  assert.match(source, /"Connecting…"/u);
  assert.match(source, /"Camera unavailable"/u);
  assert.match(source, /"Try again"/u);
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
  assert.match(source, /onPairingFailed\(\);/u);
  assert.doesNotMatch(source, /pairing-error|Couldn't connect/u);
  assert.match(
    presenterSource,
    /onPairingFailed=\{\(\) => onSetPairingMode\("waiting"\)\}/u,
  );
  const waitingPresentation = presenterSource.slice(
    presenterSource.indexOf('if (pairingMode === "waiting")'),
    presenterSource.indexOf("function SessionPermissionRow"),
  );
  assert.match(
    waitingPresentation,
    /message=\{\s*controller\.state\.message \?\?/u,
  );
  assert.equal(
    (waitingPresentation.match(/label="Scan again"/gu) ?? []).length,
    1,
  );
});

test("a stalled QR pairing can be cancelled without weakening other busy dismissals", () => {
  assert.match(
    source,
    /<WrenButton\s+label="Cancel"\s+onPress=\{close\}\s+style=\{styles\.action\}\s+variant="secondary"/u,
  );
  assert.doesNotMatch(source, /disabled=\{scanState === "pairing"\}/u);
  assert.match(
    presenterSource,
    /const pairingCanBeCancelled =\s*controller\.state\.pairing\.milestone === "pairing" \|\|\s*controller\.state\.pairing\.milestone === "awaiting-proposal"/u,
  );
  assert.match(
    presenterSource,
    /dismissDisabled=\{controller\.busy && !pairingCanBeCancelled\}/u,
  );
  assert.match(
    sheetSource,
    /onRequestClose=\{\(\) => \{\s*if \(!dismissDisabled\) onClose\(\);/u,
  );
  assert.match(
    sheetSource,
    /<Pressable[\s\S]*?disabled=\{dismissDisabled\}[\s\S]*?onPress=\{onClose\}/u,
  );
  assert.match(
    homeSource,
    /if \(activeSheet === "walletconnect"\) cancelWalletConnectPairing\(\);/u,
  );
  assert.match(
    hookSource,
    /const cancelPairing = useCallback\(\(\) => \{\s*transport\.current\?\.cancelPairing\(\);/u,
  );
});

test("a stalled pasted pairing also keeps Close available and cancels its transport wait", () => {
  const pasteAndWaiting = presenterSource.slice(
    presenterSource.indexOf('if (pairingMode === "waiting")'),
    presenterSource.indexOf("function SessionPermissionRow"),
  );
  assert.match(pasteAndWaiting, /Keep Wren open while the app connects\./u);
  assert.match(
    homeSource,
    /const pairingModeFromLifecycle =[\s\S]*?milestone === "pairing"[\s\S]*?milestone === "awaiting-proposal"/u,
  );
  assert.match(
    homeSource,
    /const closeSheet = \(\) => \{[\s\S]*?if \(activeSheet === "walletconnect"\) cancelWalletConnectPairing\(\);/u,
  );
});
