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

  it("iOS personal and EIP-712 V4 signing stay disabled", () => {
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

  it("iOS native-transfer signing remains disabled", () => {
    const iosModule = read("modules/wren-vault/ios/WrenVaultModule.swift");
    assert.match(iosModule, /nativeTransferSigningFlowsEnabled = false/);
  });

  it("iOS contract-call signing remains disabled", () => {
    const iosModule = read("modules/wren-vault/ios/WrenVaultModule.swift");
    assert.match(iosModule, /contractCallSigningFlowsEnabled = false/);
  });

  it("iOS native secret flows remain disabled", () => {
    const module = read("modules/wren-vault/ios/WrenVaultModule.swift");
    assert.match(module, /private static let secretFlowsEnabled = false/);
  });
});
