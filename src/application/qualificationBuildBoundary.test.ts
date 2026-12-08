import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const capabilities = readFileSync(
  "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/AndroidBuildCapabilities.kt",
  "utf8",
);
const iosModule = readFileSync(
  "modules/wren-vault/ios/WrenVaultModule.swift",
  "utf8",
);

test("Android distribution capabilities are enabled while iOS remains dormant", () => {
  for (const name of [
    "SECRET_FLOWS",
    "SEED_DERIVATION",
    "PERSONAL_SIGNING",
    "EIP712_V4_SIGNING",
    "NATIVE_TRANSFER_SIGNING",
    "CONTRACT_CALL_SIGNING",
    "ERC20_TRANSFER_SIGNING",
  ]) {
    assert.match(
      capabilities,
      new RegExp(`DISTRIBUTION_${name}_ENABLED = true`),
    );
  }
  assert.match(iosModule, /Constant\("qualificationBuild"\) \{ false \}/u);
  assert.match(iosModule, /"qualificationBuild": false/u);
});
