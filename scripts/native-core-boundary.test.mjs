import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

function read(path) {
  return readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
}

describe("native core boundary", () => {
  it("keeps the CocoaPods header identical to the Rust ABI header", () => {
    assert.equal(
      read("modules/wren-vault/ios/WrenCore.h"),
      read("crates/wren-core-ffi/include/wren_core.h"),
    );
  });

  it("iOS ERC-20 signing remains disabled", () => {
    const flow = read("modules/wren-vault/ios/IOSErc20Transfer.swift");
    assert.match(flow, /static let enabled = false/);
  });

  it("Expo modules cannot expose raw core transaction analysis and finalization", () => {
    for (const module of [
      read(
        "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/WrenVaultModule.kt",
      ),
      read("modules/wren-vault/ios/WrenVaultModule.swift"),
    ]) {
      assert.doesNotMatch(module, /analyzeEip712V4|wren_eip712_v4_analyze/);
      assert.doesNotMatch(
        module,
        /analyzeNativeTransfer|finalizeNativeTransfer|wren_native_transfer_/,
      );
      assert.doesNotMatch(
        module,
        /analyzeContractCall|finalizeContractCall|wren_contract_call_/,
      );
    }
  });

  it("personal signing bridge rejects caller-authored authority and iOS signing stays disabled", () => {
    const types = read("modules/wren-vault/src/WrenVault.types.ts");
    const requestStart = types.indexOf(
      "export interface WrenVaultPersonalSignRequest",
    );
    const requestEnd = types.indexOf(
      "export interface WrenVaultEip712V4SignRequest",
      requestStart,
    );
    assert.notEqual(requestStart, -1);
    assert.notEqual(requestEnd, -1);
    const publicRequest = types.slice(requestStart, requestEnd);
    assert.doesNotMatch(
      publicRequest,
      /digest|signature|display|encoding|risks|siwe/i,
    );
    const iosModule = read("modules/wren-vault/ios/WrenVaultModule.swift");
    assert.match(
      iosModule,
      /private static let personalSigningEnabled = false/,
    );
    assert.match(
      iosModule,
      /private static let eip712V4SigningEnabled = false/,
    );
  });

  it("EIP-712 V4 bridge rejects caller-authored review authority", () => {
    const types = read("modules/wren-vault/src/WrenVault.types.ts");
    const requestStart = types.indexOf(
      "export interface WrenVaultEip712V4SignRequest",
    );
    const requestEnd = types.indexOf(
      "export type WrenVaultSigningRequest",
      requestStart,
    );
    assert.notEqual(requestStart, -1);
    assert.notEqual(requestEnd, -1);
    const publicRequest = types.slice(requestStart, requestEnd);
    assert.doesNotMatch(
      publicRequest,
      /readonly (?:digest|domainSeparator|messageHash|risk|review|signedData|displayData|canonicalPayload)\b/,
    );
  });

  it("native-transfer bridge rejects caller-authored review authority and iOS remains disabled", () => {
    const types = read("modules/wren-vault/src/WrenVault.types.ts");
    const requestStart = types.indexOf(
      "export interface WrenVaultNativeTransferSigningRequest",
    );
    const requestEnd = types.indexOf(
      "export type WrenVaultNativeTransferSigningResult",
      requestStart,
    );
    assert.notEqual(requestStart, -1);
    assert.notEqual(requestEnd, -1);
    const publicRequest = types.slice(requestStart, requestEnd);
    assert.doesNotMatch(
      publicRequest,
      /readonly (?:digest|signature|warning|risk|maximumTotal|maximumFee|balanceAfter|approved)\b/,
    );
    const iosModule = read("modules/wren-vault/ios/WrenVaultModule.swift");
    assert.match(iosModule, /nativeTransferSigningFlowsEnabled = false/);
  });

  it("contract-call bridge rejects caller-authored review authority and iOS remains disabled", () => {
    const domainTypes = read("src/domain/contractCallExecution.ts");
    const requestStart = domainTypes.indexOf(
      "export interface ContractCallSigningRequest",
    );
    const requestEnd = domainTypes.indexOf(
      "export type ContractCallSigningAuthorization",
      requestStart,
    );
    assert.notEqual(requestStart, -1);
    assert.notEqual(requestEnd, -1);
    const publicRequest = domainTypes.slice(requestStart, requestEnd);
    assert.doesNotMatch(
      publicRequest,
      /readonly (?:digest|signature|risk|warning|targetClass|maximumCost|maximumFee|balanceAfter|approved)\b/,
    );
    const iosModule = read("modules/wren-vault/ios/WrenVaultModule.swift");
    assert.match(iosModule, /contractCallSigningFlowsEnabled = false/);
  });

  it("iOS native secret flows remain disabled", () => {
    const module = read("modules/wren-vault/ios/WrenVaultModule.swift");
    assert.match(module, /private static let secretFlowsEnabled = false/);
  });
});
