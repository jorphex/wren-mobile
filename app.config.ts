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
    scheme: qualification ? "wren-qualification" : config.scheme,
    slug: qualification ? "wren-mobile-qualification" : config.slug,
    plugins: [...(config.plugins ?? []), "expo-sharing"],
    android: {
      ...config.android,
      allowBackup: false,
      blockedPermissions: [
        ...(config.android?.blockedPermissions ?? []),
        "android.permission.SYSTEM_ALERT_WINDOW",
        "android.permission.READ_EXTERNAL_STORAGE",
        "android.permission.WRITE_EXTERNAL_STORAGE",
        "android.permission.READ_MEDIA_IMAGES",
        "android.permission.DETECT_SCREEN_CAPTURE",
        "android.permission.RECEIVE_BOOT_COMPLETED",
        "android.permission.WAKE_LOCK",
        "com.google.android.c2dm.permission.RECEIVE",
        "com.google.android.finsky.permission.BIND_GET_INSTALL_REFERRER_SERVICE",
        "com.sec.android.provider.badge.permission.READ",
        "com.sec.android.provider.badge.permission.WRITE",
        "com.htc.launcher.permission.READ_SETTINGS",
        "com.htc.launcher.permission.UPDATE_SHORTCUT",
        "com.sonyericsson.home.permission.BROADCAST_BADGE",
        "com.sonymobile.home.permission.PROVIDER_INSERT_BADGE",
        "com.anddoes.launcher.permission.UPDATE_COUNT",
        "com.majeur.launcher.permission.UPDATE_BADGE",
        "com.huawei.android.launcher.permission.CHANGE_BADGE",
        "com.huawei.android.launcher.permission.READ_SETTINGS",
        "com.huawei.android.launcher.permission.WRITE_SETTINGS",
        "android.permission.READ_APP_BADGE",
        "com.oppo.launcher.permission.READ_SETTINGS",
        "com.oppo.launcher.permission.WRITE_SETTINGS",
        "me.everything.badger.permission.BADGE_COUNT_READ",
        "me.everything.badger.permission.BADGE_COUNT_WRITE",
      ],
      package: qualification
        ? "io.github.jorphex.wren.mobile.qualification"
        : "io.github.jorphex.wren.mobile",
    },
  };
  return withWrenAndroidSecurity(configured);
};
