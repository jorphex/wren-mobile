import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

function read(path) {
  return readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
}

describe("native Web3 V3 keystore import boundary", () => {
  it("Android keystore import checks its distribution gate before parsing", () => {
    const capabilities = read(
      "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/AndroidBuildCapabilities.kt",
    );
    const module = read(
      "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/WrenVaultModule.kt",
    );
    assert.match(
      capabilities,
      /const val DISTRIBUTION_WEB3_KEYSTORE_IMPORT_ENABLED = true/,
    );
    assert.match(
      capabilities,
      /DISTRIBUTION_WEB3_KEYSTORE_IMPORT_ENABLED \|\| qualificationBuild/,
    );
    const gate = module.indexOf(
      "!AndroidBuildCapabilities.web3KeystoreImportEnabled",
    );
    const parse = module.indexOf(
      "AndroidSecretFlowRequestParser.parse(request)",
      gate,
    );
    assert.ok(gate >= 0 && parse > gate);
  });

  it("iOS keystore import remains disabled before parsing", () => {
    const module = read("modules/wren-vault/ios/WrenVaultModule.swift");
    assert.match(
      module,
      /private static let web3KeystoreImportEnabled = false/,
    );
    assert.match(module, /"canImportKeystore": false/);
    const gate = module.indexOf(
      "isKeystoreImport ? Self.web3KeystoreImportEnabled",
    );
    const parse = module.indexOf("IOSSecretFlowRequest(record: request)", gate);
    assert.ok(gate >= 0 && parse > gate);
  });
});
