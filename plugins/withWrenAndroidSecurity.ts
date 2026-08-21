import {
  type ConfigPlugin,
  withAndroidManifest,
  withDangerousMod,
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

export const withWrenAndroidSecurity: ConfigPlugin = (config) => {
  const manifestConfigured = withAndroidManifest(config, (candidate) => {
    const application = candidate.modResults.manifest.application?.[0];
    if (!application)
      throw new Error("Android application manifest is missing");
    application.$["android:allowBackup"] = "false";
    application.$["android:fullBackupContent"] = "false";
    application.$["android:dataExtractionRules"] = "@xml/data_extraction_rules";
    return candidate;
  });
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
