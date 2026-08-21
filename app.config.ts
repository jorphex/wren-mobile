import type { ConfigContext, ExpoConfig } from "expo/config";

import { withWrenAndroidSecurity } from "./plugins/withWrenAndroidSecurity.ts";

function qualificationRequested(): boolean {
  const value = process.env.WREN_QUALIFICATION_BUILD;
  if (value === undefined || value === "0") return false;
  if (value === "1") return true;
  throw new Error("WREN_QUALIFICATION_BUILD must be 0, 1, or unset");
}

export default ({ config }: ConfigContext): ExpoConfig => {
  const qualification = qualificationRequested();
  const configured: ExpoConfig = {
    ...config,
    name: qualification ? "Wren Qualification" : "Wren",
    android: {
      ...config.android,
      allowBackup: false,
      package: qualification
        ? "io.github.jorphex.wren.mobile.qualification"
        : "io.github.jorphex.wren.mobile",
    },
  };
  return withWrenAndroidSecurity(configured);
};
