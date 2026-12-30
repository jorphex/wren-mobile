import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import test from "node:test";

const capabilities = readFileSync(
  "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/AndroidBuildCapabilities.kt",
  "utf8",
);
const iosModule = readFileSync(
  "modules/wren-vault/ios/WrenVaultModule.swift",
  "utf8",
);

const QUALIFICATION_IDENTITY_ALLOWLIST = new Set([
  "app/settings/about.tsx",
  "src/application/accountRemovalRuntime.native.ts",
  "src/components/walletConnect/WalletConnectProvider.tsx",
]);

function collectSourceFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      results.push(...collectSourceFiles(full));
    } else if (
      /\.(ts|tsx)$/u.test(entry) &&
      !/\.test\.(ts|tsx)$/u.test(entry)
    ) {
      results.push(full.split(path.sep).join("/"));
    }
  }
  return results;
}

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

test("WrenVaultModule.qualificationBuild is restricted to build-identity callers, never feature gates", () => {
  const offenders: string[] = [];
  for (const root of ["app", "src"]) {
    for (const file of collectSourceFiles(root)) {
      const source = readFileSync(file, "utf8");
      if (
        source.includes("WrenVaultModule.qualificationBuild") &&
        !QUALIFICATION_IDENTITY_ALLOWLIST.has(file)
      ) {
        offenders.push(file);
      }
    }
  }
  assert.deepEqual(
    offenders,
    [],
    `Use WrenVaultModule.nativeSigningEnabled or per-capability flags instead of WrenVaultModule.qualificationBuild in: ${offenders.join(", ")}`,
  );
});
