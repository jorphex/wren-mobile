import {
  type ConfigPlugin,
  withAppBuildGradle,
  withAndroidManifest,
  withDangerousMod,
  withGradleProperties,
} from "@expo/config-plugins";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

const EXTRACTION_RULES = `<?xml version="1.0" encoding="utf-8"?>
<data-extraction-rules>
  <cloud-backup disableIfNoEncryptionCapabilities="true">
    <exclude domain="root" path="." />
    <exclude domain="file" path="." />
    <exclude domain="database" path="." />
    <exclude domain="sharedpref" path="." />
    <exclude domain="external" path="." />
    <exclude domain="device_root" path="." />
    <exclude domain="device_file" path="." />
    <exclude domain="device_database" path="." />
    <exclude domain="device_sharedpref" path="." />
  </cloud-backup>
  <device-transfer>
    <exclude domain="root" path="." />
    <exclude domain="file" path="." />
    <exclude domain="database" path="." />
    <exclude domain="sharedpref" path="." />
    <exclude domain="external" path="." />
    <exclude domain="device_root" path="." />
    <exclude domain="device_file" path="." />
    <exclude domain="device_database" path="." />
    <exclude domain="device_sharedpref" path="." />
  </device-transfer>
</data-extraction-rules>
`;

const RELEASE_SIGNING_GRADLE = `

// Wren qualification/release artifacts must never inherit Expo's debug key.
def wrenReleaseStoreFile = System.getenv('WREN_RELEASE_STORE_FILE')
def wrenReleaseStorePassword = System.getenv('WREN_RELEASE_STORE_PASSWORD')
def wrenReleaseKeyAlias = System.getenv('WREN_RELEASE_KEY_ALIAS')
def wrenReleaseKeyPassword = System.getenv('WREN_RELEASE_KEY_PASSWORD')
def wrenReleaseSigningConfigured = [
    wrenReleaseStoreFile,
    wrenReleaseStorePassword,
    wrenReleaseKeyAlias,
    wrenReleaseKeyPassword,
].every { value -> value != null && !value.isEmpty() }

android {
    signingConfigs {
        if (wrenReleaseSigningConfigured) {
            wrenRelease {
                storeFile file(wrenReleaseStoreFile)
                storePassword wrenReleaseStorePassword
                keyAlias wrenReleaseKeyAlias
                keyPassword wrenReleaseKeyPassword
            }
        }
    }
    buildTypes {
        release {
            signingConfig wrenReleaseSigningConfigured ? signingConfigs.wrenRelease : null
        }
    }
}

gradle.taskGraph.whenReady { graph ->
    def packagesRelease = graph.allTasks.any { task ->
        task.project == project && task.name == 'assembleRelease'
    }
    if (packagesRelease && !wrenReleaseSigningConfigured) {
        throw new GradleException('Release signing requires the WREN_RELEASE_* environment')
    }
}
`;

export const withWrenAndroidSecurity: ConfigPlugin = (config) => {
  const architectureConfigured = withGradleProperties(config, (candidate) => {
    candidate.modResults = candidate.modResults.filter(
      (property) => property.key !== "reactNativeArchitectures",
    );
    candidate.modResults.push({
      type: "property",
      key: "reactNativeArchitectures",
      value: "arm64-v8a,x86_64",
    });
    return candidate;
  });
  const signingConfigured = withAppBuildGradle(
    architectureConfigured,
    (candidate) => {
      if (!candidate.modResults.contents.includes(RELEASE_SIGNING_GRADLE)) {
        candidate.modResults.contents += RELEASE_SIGNING_GRADLE;
      }
      return candidate;
    },
  );
  const manifestConfigured = withAndroidManifest(
    signingConfigured,
    (candidate) => {
      const application = candidate.modResults.manifest.application?.[0];
      if (!application)
        throw new Error("Android application manifest is missing");
      application.$["android:allowBackup"] = "false";
      application.$["android:fullBackupContent"] = "false";
      application.$["android:dataExtractionRules"] =
        "@xml/data_extraction_rules";
      return candidate;
    },
  );
  return withDangerousMod(manifestConfigured, [
    "android",
    async (candidate) => {
      const directory = path.join(
        candidate.modRequest.platformProjectRoot,
        "app/src/main/res/xml",
      );
      await mkdir(directory, { recursive: true });
      await writeFile(
        path.join(directory, "data_extraction_rules.xml"),
        EXTRACTION_RULES,
        "utf8",
      );
      return candidate;
    },
  ]);
};
