import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

function read(path) {
  return readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
}

test("ordinary Android and every iOS build reject Sweep before parsing", () => {
  const capabilities = read(
    "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/AndroidBuildCapabilities.kt",
  );
  const androidModule = read(
    "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/WrenVaultModule.kt",
  );
  const iosPolicy = read("modules/wren-vault/ios/IOSSweepCall.swift");
  const iosModule = read("modules/wren-vault/ios/WrenVaultModule.swift");

  assert.match(capabilities, /DISTRIBUTION_SWEEP_CALL_SIGNING_ENABLED = false/);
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

test("Android Sweep uses only profile-specific review and finalization", () => {
  const parser = read(
    "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/AndroidSweepCall.kt",
  );
  const flow = read(
    "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/AndroidSweepCallSigningFlow.kt",
  );
  const coordinator = read(
    "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/AndroidVaultCoordinator.kt",
  );

  assert.match(parser, /AndroidNativeTransferRequestParser\.parse/);
  assert.match(parser, /AndroidErc20TransferRequestParser\.parse/);
  assert.match(flow, /finishSweepNativeTransferSign/);
  assert.match(flow, /finishErc20TransferSign/);
  assert.match(coordinator, /executeNativeTransferSign/);
  assert.doesNotMatch(flow, /signEvmDigest|generic/i);
  assert.match(parser, /does not approve, sign, or send the rest/);
  assert.match(parser, /succeeds onchain cannot be undone/);
  assert.match(flow, /"broadcastable" to false/);
  assert.match(parser, /object AndroidSweepContinuationRegistry/);
  assert.match(parser, /request\.continuationSessionId == active\.sessionId/);
  assert.match(parser, /UUID\.randomUUID\(\)\.toString\(\)/);
  assert.doesNotMatch(parser, /confirmedPrefix/);
});

test("dormant iOS Sweep source preserves the same bounded secure flow", () => {
  const flow = read("modules/wren-vault/ios/IOSSweepCall.swift");
  const module = read("modules/wren-vault/ios/WrenVaultModule.swift");
  const coordinator = read("modules/wren-vault/ios/IOSVaultCoordinator.swift");

  assert.match(flow, /IOSNativeTransferRequestParser\.parse/);
  assert.match(flow, /IOSErc20TransferRequestParser\.parse/);
  assert.match(flow, /coordinator\.nativeTransferSign/);
  assert.match(flow, /coordinator\.erc20TransferSign/);
  assert.match(flow, /UIApplication\.didEnterBackgroundNotification/);
  assert.match(flow, /UIScreen\.capturedDidChangeNotification/);
  assert.match(flow, /operationBoundaryIsCurrent/);
  assert.match(flow, /cancelForApplication/);
  assert.match(flow, /succeeds onchain cannot be undone/);
  assert.match(flow, /does not approve, sign, or send the rest/);
  assert.match(module, /sweepCallAdmissionIsCurrent/);
  assert.match(module, /"broadcastable": false/);
  assert.match(flow, /enum IOSSweepContinuationRegistry/);
  assert.match(flow, /request\.continuationSessionId == state\.sessionId/);
  assert.doesNotMatch(flow, /confirmedPrefix/);
  assert.match(coordinator, /case signed\(raw: Data, hash: Data\)/);
  assert.doesNotMatch(
    flow,
    /submitExact|eth_sendRawTransaction|\.broadcast\(/i,
  );
});

test("Sweep bridge exposes one exact capability and operation-scoped cancellation", () => {
  const types = read("modules/wren-vault/src/WrenVault.types.ts");
  const module = read("modules/wren-vault/src/WrenVaultModule.ts");
  const adapter = read("src/adapters/nativeVault/vault.ts");
  const status = read("src/adapters/nativeVault/status.ts");

  assert.match(types, /readonly canSignSweepCall: boolean/);
  assert.match(module, /presentSweepCallSigningFlowAsync/);
  assert.match(module, /cancelSweepCallSigningFlowAsync/);
  assert.match(module, /clearSweepContinuationAsync/);
  assert.match(status, /status\.schemaVersion !== 8/);
  assert.match(status, /"canSignSweepCall"/);
  assert.match(adapter, /operationId !== activeSweepOperationId/);
  assert.match(adapter, /cancelSweepCallSigningFlowAsync\(operationId\)/);
});
