import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

function read(path) {
  return readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
}

test("Android checks Sweep gate before parsing and every iOS build rejects Sweep before parsing", () => {
  const capabilities = read(
    "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/AndroidBuildCapabilities.kt",
  );
  const androidModule = read(
    "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/WrenVaultModule.kt",
  );
  const iosPolicy = read("modules/wren-vault/ios/IOSSweepCall.swift");
  const iosModule = read("modules/wren-vault/ios/WrenVaultModule.swift");
  assert.match(capabilities, /DISTRIBUTION_SWEEP_CALL_SIGNING_ENABLED = true/);
  assert.match(
    capabilities,
    /DISTRIBUTION_SWEEP_CALL_SIGNING_ENABLED \|\| qualificationBuild/,
  );
  const androidGate = androidModule.indexOf(
    "if (AndroidSweepCallLaunchGate.rejectsBeforeParse())",
  );
  const androidParse = androidModule.indexOf(
    "AndroidSweepCallRequestParser.parse(request, selectedSigner, nowMs)",
    androidGate,
  );
  assert.ok(androidGate >= 0 && androidParse > androidGate);
  assert.match(iosPolicy, /static let distributionEnabled = false/);
  assert.match(iosPolicy, /static let qualificationEnabled = false/);
  const iosGate = iosModule.indexOf("guard Self.sweepCallSigningEnabled else");
  const iosUnavailable = iosModule.indexOf(
    'promise.reject("E_SWEEP_CALL_UNAVAILABLE"',
    iosGate,
  );
  assert.ok(iosGate >= 0 && iosUnavailable > iosGate);
  const iosParse = iosModule.indexOf(
    "IOSSweepCallRequestParser.parse(request, selectedSigner: admission.signer)",
    iosGate,
  );
  assert.ok(iosParse > iosUnavailable);
});
