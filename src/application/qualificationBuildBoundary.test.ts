import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import test from "node:test";

const capabilities = readFileSync(
  "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/AndroidBuildCapabilities.kt",
  "utf8",
);
const moduleBuild = readFileSync(
  "modules/wren-vault/android/build.gradle",
  "utf8",
);
const androidModule = readFileSync(
  "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/WrenVaultModule.kt",
  "utf8",
);
const iosModule = readFileSync(
  "modules/wren-vault/ios/WrenVaultModule.swift",
  "utf8",
);
const appConfig = readFileSync("app.config.ts", "utf8");
const root = readFileSync("app/_layout.tsx", "utf8");
const plugin = readFileSync("plugins/withWrenAndroidSecurity.ts", "utf8");
const buildScript = readFileSync("scripts/build-qualification-apk.sh", "utf8");

test("distribution capabilities remain independent literal false values", () => {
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
      new RegExp(`DISTRIBUTION_${name}_ENABLED = false`),
    );
  }
  assert.match(iosModule, /Constant\("qualificationBuild"\) \{ false \}/u);
  assert.match(iosModule, /"qualificationBuild": false/u);
});

test("qualification requires both an explicit config environment and Gradle property", () => {
  assert.match(appConfig, /WREN_QUALIFICATION_BUILD/u);
  assert.match(appConfig, /io\.github\.jorphex\.wren\.mobile\.qualification/u);
  assert.match(moduleBuild, /gradleProperty\('wrenQualificationBuild'\)/u);
  assert.match(moduleBuild, /orElse\('false'\)/u);
  assert.match(
    buildScript,
    /WREN_QUALIFICATION_BUILD=1 npx expo prebuild --clean --platform android/u,
  );
  assert.match(buildScript, /-PwrenQualificationBuild=true/u);
  assert.notEqual(
    statSync("scripts/build-qualification-apk.sh").mode & 0o100,
    0,
  );
});

test("qualification is permanently distinguished and Android backup is excluded", () => {
  assert.match(androidModule, /Constant\("qualificationBuild"\)/u);
  assert.match(root, /QUALIFICATION BUILD · TEST FUNDS ONLY/u);
  assert.match(root, /WrenVaultModule\.qualificationBuild === true/u);
  assert.match(plugin, /android:allowBackup/u);
  assert.match(plugin, /android:dataExtractionRules/u);
  assert.match(plugin, /<device-transfer>/u);
  assert.match(plugin, /<exclude domain="database" path="\." \/>/u);
});
