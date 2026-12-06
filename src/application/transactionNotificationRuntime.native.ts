import * as Notifications from "expo-notifications";
import { AppState, Platform } from "react-native";

import {
  LOCAL_ACTIVITY_NOTIFICATION_KIND,
  type LocalActivityNotification,
} from "./activityNotifications";
import {
  LOCAL_TRANSACTION_NOTIFICATION_KIND,
  type LocalTransactionNotification,
} from "./transactionNotifications";

export const TRANSACTION_NOTIFICATION_CHANNEL_ID = "transaction-status";
export type TransactionNotificationPermissionOutcome =
  "granted" | "declined" | "blocked" | "unavailable";

function permissionAllowsAlerts(
  status: Notifications.NotificationPermissionsStatus,
): boolean {
  return (
    status.granted ||
    status.ios?.status === Notifications.IosAuthorizationStatus.AUTHORIZED ||
    status.ios?.status === Notifications.IosAuthorizationStatus.PROVISIONAL ||
    status.ios?.status === Notifications.IosAuthorizationStatus.EPHEMERAL
  );
}

async function ensureTransactionNotificationChannel(): Promise<void> {
  if (Platform.OS !== "android") return;
  await Notifications.setNotificationChannelAsync(
    TRANSACTION_NOTIFICATION_CHANNEL_ID,
    {
      name: "Transaction status",
      description: "Best-effort local updates for submitted transactions.",
      importance: Notifications.AndroidImportance.DEFAULT,
      lockscreenVisibility: Notifications.AndroidNotificationVisibility.PRIVATE,
      showBadge: false,
      sound: null,
      enableLights: false,
      enableVibrate: false,
    },
  );
}

export function installTransactionNotificationHandler(): () => void {
  Notifications.setNotificationHandler({
    handleNotification: async () => {
      const background = AppState.currentState === "background";
      return {
        shouldShowBanner: background,
        shouldShowList: background,
        shouldPlaySound: false,
        shouldSetBadge: false,
      };
    },
  });
  return () => Notifications.setNotificationHandler(null);
}

export async function canPostTransactionNotification(): Promise<boolean> {
  return (await readTransactionNotificationPermission()) === "granted";
}

export async function readTransactionNotificationPermission(): Promise<
  Exclude<TransactionNotificationPermissionOutcome, "declined">
> {
  try {
    await ensureTransactionNotificationChannel();
    return permissionAllowsAlerts(await Notifications.getPermissionsAsync())
      ? "granted"
      : "blocked";
  } catch {
    return "unavailable";
  }
}

/** Requests OS permission only after the user explicitly enables the setting. */
export async function requestTransactionNotificationPermission(): Promise<TransactionNotificationPermissionOutcome> {
  try {
    await ensureTransactionNotificationChannel();
    const current = await Notifications.getPermissionsAsync();
    if (permissionAllowsAlerts(current)) return "granted";
    if (!current.canAskAgain) return "blocked";
    const requested = await Notifications.requestPermissionsAsync({
      ios: {
        allowAlert: true,
        allowBadge: false,
        allowSound: false,
      },
    });
    return permissionAllowsAlerts(requested) ? "granted" : "declined";
  } catch {
    return "unavailable";
  }
}

export async function postTransactionNotification(
  notification: LocalTransactionNotification,
): Promise<void> {
  await ensureTransactionNotificationChannel();
  await Notifications.scheduleNotificationAsync({
    content: {
      title: notification.title,
      body: notification.body,
      data: {
        kind: LOCAL_TRANSACTION_NOTIFICATION_KIND,
        route: notification.route,
      },
      sound: false,
    },
    trigger:
      Platform.OS === "android"
        ? { channelId: TRANSACTION_NOTIFICATION_CHANNEL_ID }
        : null,
  });
}

export async function postActivityNotification(
  notification: LocalActivityNotification,
): Promise<void> {
  await ensureTransactionNotificationChannel();
  await Notifications.scheduleNotificationAsync({
    content: {
      title: notification.title,
      body: notification.body,
      data: {
        kind: LOCAL_ACTIVITY_NOTIFICATION_KIND,
        route: notification.route,
      },
      sound: false,
    },
    trigger:
      Platform.OS === "android"
        ? { channelId: TRANSACTION_NOTIFICATION_CHANNEL_ID }
        : null,
  });
}
