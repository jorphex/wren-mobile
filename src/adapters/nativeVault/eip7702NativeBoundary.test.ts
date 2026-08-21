import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const androidRequest = readFileSync(
  "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/AndroidEip7702Revocation.kt",
  "utf8",
);
const androidModule = readFileSync(
  "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/WrenVaultModule.kt",
  "utf8",
);
const iosRequest = readFileSync(
  "modules/wren-vault/ios/IOSEip7702Revocation.swift",
  "utf8",
);
const iosCoordinator = readFileSync(
  "modules/wren-vault/ios/IOSVaultCoordinator.swift",
  "utf8",
);
const iosModule = readFileSync(
  "modules/wren-vault/ios/WrenVaultModule.swift",
  "utf8",
);
const androidFlow = readFileSync(
  "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/AndroidEip7702RevocationSigningFlow.kt",
  "utf8",
);
const iosPodspec = readFileSync(
  "modules/wren-vault/ios/WrenVault.podspec",
  "utf8",
);

test("native EIP-7702 review binds every displayed transaction field to core analysis", () => {
  assert.match(
    androidRequest,
    /fun matches\(request: AndroidEip7702RevocationRequest/u,
  );
  assert.match(androidRequest, /gas\.multiply\(maxFee\) != maximumNativeFee/u);
  assert.match(
    androidModule,
    /AndroidEip7702RevocationAnalyzer\.matches\(parsed, analyzed\.analysis\)/u,
  );

  assert.match(
    iosRequest,
    /func matches\(_ request: IOSEip7702RevocationRequest\)/u,
  );
  assert.match(
    iosRequest,
    /maxFee\.multiplied\(by: gasValue\) == maximumNativeFee/u,
  );
  assert.match(iosModule, /analysis\.matches\(parsed\)/u);
  assert.match(iosCoordinator, /fresh\.matches\(request\)/u);
  assert.doesNotMatch(iosCoordinator, /IOSEip7702RevocationAnalyzer/u);
});

test("iOS decodes canonical mixed-case signer addresses without weakening template hex", () => {
  assert.match(iosRequest, /\^0x\[0-9A-Fa-f\]\{40\}\$/u);
  assert.match(iosRequest, /lowerHex\(templateHex, maximum: 2_048\)/u);
  assert.match(iosRequest, /guard let addressBytes = addressHex\(address\)/u);
});

test("native admission and results preserve lowercase snapshot authority and EIP-55 public output", () => {
  assert.match(androidRequest, /address\.lowercase\(\)/u);
  assert.match(
    androidFlow,
    /AndroidSeedChildDerivationPublicAddress\.checksummed/u,
  );
  assert.match(
    iosModule,
    /candidate\.signer\.address\.lowercased\(\) == admission\.signer\.address/u,
  );
  assert.match(
    iosRequest,
    /IOSSeedChildDerivationController\.checksummedAddress\(signer\)/u,
  );
});

test("native review cannot suppress the delegation warning or survive iOS capture", () => {
  assert.match(androidRequest, /warnings != expectedWarnings/u);
  assert.match(
    iosRequest,
    /warnings == \(testnet \? \["testnet", "delegated-account"\] : \["delegated-account"\]\)/u,
  );
  assert.match(iosRequest, /UIApplication\.userDidTakeScreenshotNotification/u);
  assert.match(iosPodspec, /eip7702_revocation\.rs/u);
  assert.match(iosPodspec, /IOSEip7702Revocation\.swift/u);
});
