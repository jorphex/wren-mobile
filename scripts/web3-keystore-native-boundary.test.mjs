import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

function read(path) {
  return readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
}

describe("native Web3 V3 keystore import boundary", () => {
  it("keeps the TypeScript bridge public-only and inventory-complete", () => {
    const types = read("modules/wren-vault/src/WrenVault.types.ts");
    const ports = read("src/ports/vault.ts");
    const adapter = read("src/adapters/nativeVault/vault.ts");
    const snapshot = read("src/adapters/nativeVault/secretFlow.ts");
    const application = read("src/application/nativeSecretAccounts.ts");
    const admission = read("src/application/nativeSecretAccountAdmission.ts");

    assert.match(types, /readonly schemaVersion: 8/);
    assert.match(types, /readonly canImportKeystore: boolean/);
    assert.match(types, /\| "importKeystore";/);
    assert.match(types, /readonly occupiedAddresses: readonly string\[\]/);
    const secretRequest = types.slice(
      types.indexOf("export type WrenVaultSecretFlowRequest"),
      types.indexOf("export interface WrenVaultReconciliationResult"),
    );
    assert.doesNotMatch(
      secretRequest,
      /readonly (?:keystoreJson|keystoreBytes|uri|password|secret|path):/i,
    );
    assert.match(ports, /importKeystore\(\): Promise<NativeSecretFlowResult>/);
    assert.match(
      adapter,
      /presentSecretFlowAsync\(\{ kind: "importKeystore" \}\)/,
    );
    assert.match(snapshot, /"occupiedAddresses"/);
    assert.match(snapshot, /Managed signer is missing from occupied addresses/);
    assert.match(application, /importKeystoreAccount/);
    assert.match(application, /status\.canImportKeystore !== true/);
    assert.match(application, /mutateNativeSecretAccount/);
    assert.match(admission, /accountRegistry\.accounts/);
    assert.match(admission, /managedVaultSnapshots\.flatMap/);
  });

  it("uses native Android document and password surfaces with two exact admission checks", () => {
    const capabilities = read(
      "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/AndroidBuildCapabilities.kt",
    );
    const module = read(
      "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/WrenVaultModule.kt",
    );
    const flow = read(
      "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/AndroidSecretFlow.kt",
    );
    const operations = read(
      "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/AndroidVaultSecretOperations.kt",
    );

    assert.match(
      capabilities,
      /const val DISTRIBUTION_WEB3_KEYSTORE_IMPORT_ENABLED = false/,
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
    assert.match(module, /snapshot\.selectedChainAuthority == null/);
    assert.match(module, /vaultSnapshots\.current\(\) !== snapshot/);
    assert.match(module, /walletCallReview != null/);
    assert.match(flow, /Intent\(Intent\.ACTION_OPEN_DOCUMENT\)/);
    assert.match(flow, /ContentResolver\.SCHEME_CONTENT/);
    assert.match(flow, /openFileDescriptor\(uri, "r"\)/);
    assert.match(flow, /ParcelFileDescriptor\.AutoCloseInputStream/);
    assert.doesNotMatch(flow, /takePersistableUriPermission|uri\.path/);
    assert.match(flow, /MAX_WEB3_KEYSTORE_LENGTH = 65_536/);
    assert.match(flow, /MAX_WEB3_KEYSTORE_PASSWORD_LENGTH = 1_024/);
    assert.match(flow, /StandardCharsets\.UTF_8\.newEncoder\(\)/);
    assert.match(flow, /V1 and scrypt keystores are not supported/);
    assert.ok(
      flow.indexOf("keystoreAdmission(address)") <
        flow.indexOf('authenticateCreate("Authorize keystore import"'),
    );
    assert.ok(
      flow.indexOf("keystoreAdmission(pendingAddress)") <
        flow.indexOf("coordinator.finishCreate(operation, plaintext)"),
    );
    assert.match(operations, /WrenCoreNative\.importWeb3KeystoreV3/);
    assert.match(operations, /wipeNativeSecret\(keystoreJson\)/);
    assert.match(operations, /wipeNativeSecret\(password\)/);
  });

  it("keeps complete iOS source parity behind two literal-false gates", () => {
    const module = read("modules/wren-vault/ios/WrenVaultModule.swift");
    const flow = read("modules/wren-vault/ios/IOSSecretFlowController.swift");
    const operations = read(
      "modules/wren-vault/ios/IOSVaultSecretOperations.swift",
    );
    const coordinator = read(
      "modules/wren-vault/ios/IOSVaultCoordinator.swift",
    );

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
    assert.match(module, /latestSelectedChainAuthority != nil/);
    assert.match(module, /latestOccupiedAddresses\.contains\(address\)/);
    assert.match(flow, /UIDocumentPickerViewController\(/);
    assert.match(flow, /asCopy: false/);
    assert.match(flow, /startAccessingSecurityScopedResource\(\)/);
    assert.match(flow, /stopAccessingSecurityScopedResource\(\)/);
    assert.match(flow, /InputStream\(url: url\)/);
    assert.match(flow, /maxKeystoreFileBytes = 65_536/);
    assert.match(flow, /maxKeystorePasswordBytes = 1_024/);
    assert.match(flow, /V1 and scrypt keystores are not supported/);
    assert.match(flow, /case \.failed\(\.authenticationFailed\)/);
    assert.match(flow, /E_KEYSTORE_IMPORT_UNSUPPORTED/);
    assert.match(flow, /keystoreAdmission\(address\)/);
    assert.match(flow, /keystoreAdmission\(address\) == \.available/);
    assert.match(flow, /UIApplication\.didEnterBackgroundNotification/);
    assert.match(flow, /UIScreen\.capturedDidChangeNotification/);
    assert.match(flow, /selectedKeystoreURL = nil/);
    assert.match(operations, /wren_vault_import_web3_keystore_v3\(/);
    assert.match(operations, /let status = keystore\.consume/);
    assert.match(operations, /password\.consume/);
    assert.match(coordinator, /func createImportedKeystore\(/);
    assert.match(coordinator, /finalValidation: finalValidation/);
    assert.doesNotMatch(
      `${module}\n${flow}`,
      /expo-document-picker|DocumentPicker\.getDocumentAsync|getDocumentAsync|copyToCacheDirectory/i,
    );
  });

  it("keeps the canonical iOS header synchronized with the append-only ABI", () => {
    assert.equal(
      read("modules/wren-vault/ios/WrenCore.h"),
      read("crates/wren-core-ffi/include/wren_core.h"),
    );
  });
});
