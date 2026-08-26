import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path) => readFileSync(path, "utf8");

test("Android fee editing is an independent qualification-only native capability", () => {
  const capabilities = read(
    "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/AndroidBuildCapabilities.kt",
  );
  const module = read(
    "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/WrenVaultModule.kt",
  );
  assert.match(
    capabilities,
    /DISTRIBUTION_EIP1559_FEE_EDIT_ENABLED\s*=\s*false/u,
  );
  assert.match(
    capabilities,
    /eip1559FeeEditEnabled:\s*Boolean\s*=\s*DISTRIBUTION_EIP1559_FEE_EDIT_ENABLED\s*\|\|\s*qualificationBuild/u,
  );
  assert.match(module, /"schemaVersion" to 8/u);
  assert.match(
    module,
    /"canEditEip1559Fees" to AndroidBuildCapabilities\.eip1559FeeEditEnabled/u,
  );
  for (const method of [
    "cancelNativeTransferSigningFlowAsync",
    "cancelContractCallSigningFlowAsync",
    "cancelErc20TransferSigningFlowAsync",
  ]) {
    assert.match(module, new RegExp(`AsyncFunction\\("${method}"`, "u"));
  }
});

test("Android common proof boundary and all three rails revalidate source and successor", () => {
  const proof = read(
    "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/AndroidEip1559FeeEdit.kt",
  );
  for (const literal of [
    "eip1559-user-fee-edit-preparation-v1",
    "wren.eip1559-fee-edit.source.v1",
    "wren.eip1559-fee-edit.transaction.v1",
    "wren.eip1559-fee-edit.preparation.v1",
    "user-override",
    "access-list:empty",
  ]) {
    assert.ok(proof.includes(literal));
  }
  for (const path of [
    "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/AndroidNativeTransfer.kt",
    "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/AndroidContractCall.kt",
    "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/AndroidErc20Transfer.kt",
  ]) {
    const source = read(path);
    assert.match(source, /validatesFeeEditSource/u);
    assert.match(source, /feeEdit/u);
  }
  for (const path of [
    "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/AndroidNativeTransferSigningFlow.kt",
    "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/AndroidContractCallSigningFlow.kt",
  ]) {
    assert.match(
      read(path),
      /fun cancelForApplication[\s\S]{0,300}settle\("interrupted", lockCoordinator = false\)/u,
    );
  }
  const contract = read(
    "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/AndroidContractCall.kt",
  );
  assert.match(
    contract,
    /arrayOf\("fee-policy", "user-override", it\.fingerprint\)/u,
  );
});

test("dormant iOS mirrors strict proof, review, source rerun, and scoped cancellation policy", () => {
  const module = read("modules/wren-vault/ios/WrenVaultModule.swift");
  const proof = read("modules/wren-vault/ios/IOSEip1559FeeEdit.swift");
  assert.match(module, /"schemaVersion": 8/u);
  assert.match(module, /"canEditEip1559Fees": false/u);
  for (const literal of [
    "wren.eip1559-fee-edit.source.v1",
    "wren.eip1559-fee-edit.transaction.v1",
    "wren.eip1559-fee-edit.preparation.v1",
    "user-override",
    "access-list:empty",
  ]) {
    assert.ok(proof.includes(literal));
  }
  for (const [path, cancelMethod] of [
    [
      "modules/wren-vault/ios/IOSNativeTransferFlowController.swift",
      "cancelNativeTransferSigningFlowAsync",
    ],
    [
      "modules/wren-vault/ios/IOSContractCallFlowController.swift",
      "cancelContractCallSigningFlowAsync",
    ],
    [
      "modules/wren-vault/ios/IOSErc20Transfer.swift",
      "cancelErc20TransferSigningFlowAsync",
    ],
  ]) {
    const source = read(path);
    assert.match(source, /validatesFeeEditSource/u);
    assert.match(source, /Fees edited/u);
    assert.match(source, / wei/u);
    assert.match(source, /cancelForApplication\(operationId:/u);
    assert.match(
      source,
      /finish\(\.interrupted\(identity: request\.operationId\), lockCoordinator: false\)/u,
    );
    assert.match(module, new RegExp(`AsyncFunction\\("${cancelMethod}"`, "u"));
  }
  assert.match(
    read("modules/wren-vault/ios/IOSContractCallFlowController.swift"),
    /\["fee-policy", "user-override", feeEdit\.fingerprint\]/u,
  );
});

test("fee editing is exposed only by qualification-gated transaction controls", () => {
  for (const path of [
    "app/_layout.tsx",
    "app/(tabs)/_layout.tsx",
    "app/onboarding/_layout.tsx",
  ]) {
    assert.doesNotMatch(read(path), /eip1559FeeEdit|canEditEip1559Fees/u);
  }
  const send = read("app/send/index.tsx");
  assert.match(send, /useEip1559FeeControl/u);
  assert.match(send, /vault\.status\.qualificationBuild === true/u);
  assert.match(send, /vault\.status\.canEditEip1559Fees === true/u);
  assert.doesNotMatch(
    send,
    /executeAdmitted(?:NativeTransfer|ContractCall|Erc20Transfer)FeeEdit/u,
  );
  const walletConnect = read("src/application/walletCallRuntime.native.ts");
  assert.match(walletConnect, /status\.qualificationBuild !== true/u);
  assert.match(walletConnect, /status\.canEditEip1559Fees !== true/u);
  assert.match(walletConnect, /prepareContractCallFeeEditSource/u);
  assert.doesNotMatch(
    walletConnect,
    /executeAdmitted(?:NativeTransfer|ContractCall|Erc20Transfer)FeeEdit/u,
  );
});
