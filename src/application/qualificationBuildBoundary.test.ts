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
const signingScript = readFileSync(
  "scripts/create-qualification-signing-key.sh",
  "utf8",
);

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
  assert.match(appConfig, /wren-qualification/u);
  assert.match(appConfig, /wren-mobile-qualification/u);
  assert.match(moduleBuild, /gradleProperty\('wrenQualificationBuild'\)/u);
  assert.match(moduleBuild, /orElse\('false'\)/u);
  assert.match(
    moduleBuild,
    /applicationId != 'io\.github\.jorphex\.wren\.mobile\.qualification'/u,
  );
  assert.match(
    buildScript,
    /WREN_QUALIFICATION_BUILD=1 npx expo prebuild --clean --platform android/u,
  );
  assert.match(buildScript, /export NODE_ENV=production/u);
  assert.match(buildScript, /-PwrenQualificationBuild=true/u);
  assert.match(buildScript, /EXPO_PUBLIC_WALLETCONNECT_PROJECT_ID/u);
  assert.match(buildScript, /valid Reown project ID for qualification builds/u);
  assert.match(buildScript, /WalletConnect: configured/u);
  assert.match(buildScript, /apksigner.*verify --verbose --print-certs/su);
  assert.match(buildScript, /Android Debug/u);
  assert.match(buildScript, /aapt2.*dump permissions/su);
  assert.match(
    buildScript,
    /Qualification APK contains unexpected permission/u,
  );
  assert.match(buildScript, /expected_certificate_sha256/u);
  assert.match(buildScript, /WREN_QUALIFICATION_CERTIFICATE_SHA256/u);
  assert.match(buildScript, /canonical_signing_dir/u);
  assert.match(buildScript, /stat -f '%Lp'/u);
  assert.match(buildScript, /WREN_ANDROID_BUILD_TOOLS_ROOT/u);
  assert.match(buildScript, /openssl dgst -sha256 -r/u);
  assert.match(
    buildScript,
    /Qualification artifact directory must have mode 700/u,
  );
  assert.match(buildScript, /Qualification artifacts must have mode 600/u);
  assert.doesNotMatch(buildScript, /sort -V|sha256sum|-mindepth|-maxdepth/u);
  assert.match(buildScript, /pwd -P/u);
  assert.match(buildScript, /dump badging/u);
  assert.match(buildScript, /packaged_abis/u);
  assert.match(buildScript, /libwren_core_ffi\.so/u);
  assert.doesNotMatch(buildScript, /keytool -genkeypair/u);
  assert.match(signingScript, /keytool -genkeypair/u);
  assert.match(signingScript, /certificate\.sha256/u);
  assert.match(signingScript, /canonical_signing_dir/u);
  assert.match(signingScript, /pwd -P/u);
  assert.notEqual(
    statSync("scripts/build-qualification-apk.sh").mode & 0o100,
    0,
  );
  assert.notEqual(
    statSync("scripts/create-qualification-signing-key.sh").mode & 0o100,
    0,
  );
});

test("qualification is permanently distinguished and Android backup is excluded", () => {
  assert.match(androidModule, /Constant\("qualificationBuild"\)/u);
  assert.match(root, /Qualification build\. Test funds only\./u);
  assert.match(root, />\s*TEST FUNDS\s*</u);
  assert.match(root, /WrenVaultModule\.qualificationBuild === true/u);
  assert.match(plugin, /android:allowBackup/u);
  assert.match(plugin, /android:dataExtractionRules/u);
  assert.match(plugin, /<device-transfer>/u);
  assert.match(plugin, /<exclude domain="database" path="\." \/>/u);
  assert.match(plugin, /reactNativeArchitectures/u);
  assert.match(plugin, /arm64-v8a,x86_64/u);
  assert.match(plugin, /Release signing requires the WREN_RELEASE_\*/u);
  for (const permission of [
    "SYSTEM_ALERT_WINDOW",
    "READ_EXTERNAL_STORAGE",
    "WRITE_EXTERNAL_STORAGE",
    "READ_MEDIA_IMAGES",
    "RECEIVE_BOOT_COMPLETED",
    "com.google.android.c2dm.permission.RECEIVE",
    "com.sec.android.provider.badge.permission.WRITE",
  ]) {
    assert.match(appConfig, new RegExp(permission));
  }
  assert.doesNotMatch(appConfig, /android\.permission\.DETECT_SCREEN_CAPTURE/u);
  assert.match(buildScript, /android\.permission\.DETECT_SCREEN_CAPTURE/u);
});
