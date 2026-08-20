import * as Notifications from "expo-notifications";
import { useSQLiteContext } from "expo-sqlite";
import { useEffect } from "react";
import { AppState } from "react-native";

import {
  readTransactionNotificationPreference,
  reserveTerminalTransactionNotification,
  subscribeToTransactionNotificationPreference,
} from "../adapters/sqlite/transactionNotificationPreference";
import {
  createActivityTimelineObserver,
  type ActivityTimelineObserver,
} from "../application/activityTimeline";
import {
  canPostTransactionNotification,
  installTransactionNotificationHandler,
  postTransactionNotification,
} from "../application/transactionNotificationRuntime.native";
import {
  isLocalTransactionNotificationData,
  processTransactionNotificationCycle,
} from "../application/transactionNotifications";
import { useSingleNavigation } from "./useSingleNavigation";

/**
 * Best-effort local monitoring while this process can run in the background.
 * It is not a remote push service and makes no delivery guarantee.
 */
export function TransactionNotificationMonitor() {
  const database = useSQLiteContext();
  const navigateOnce = useSingleNavigation();
  const lastResponse = Notifications.useLastNotificationResponse();

  useEffect(() => installTransactionNotificationHandler(), []);

  useEffect(() => {
    if (!lastResponse) return;
    const data = lastResponse.notification.request.content.data;
    if (
      lastResponse.actionIdentifier !==
        Notifications.DEFAULT_ACTION_IDENTIFIER ||
      !isLocalTransactionNotificationData(data)
    ) {
      return;
    }
    if (navigateOnce("/activity")) {
      void Notifications.clearLastNotificationResponseAsync();
    }
  }, [lastResponse, navigateOnce]);

  useEffect(() => {
    let live = true;
    let generation = 0;
    let state = AppState.currentState;
    let observer: ActivityTimelineObserver | undefined;

    const stop = () => {
      observer?.stop();
      observer = undefined;
    };
    const reconcile = async () => {
      const expected = ++generation;
      if (state !== "background") {
        stop();
        return;
      }
      let enabled = false;
      try {
        enabled =
          (await readTransactionNotificationPreference(database)).preference ===
          "on";
        if (enabled) enabled = await canPostTransactionNotification();
      } catch {
        enabled = false;
      }
      if (!live || expected !== generation || state !== "background") return;
      if (!enabled) {
        stop();
        return;
      }
      if (observer) return;
      observer = createActivityTimelineObserver({
        database,
        publish(snapshot) {
          if (snapshot.phase !== "ready" && snapshot.phase !== "stale") return;
          void processTransactionNotificationCycle(snapshot, state, {
            readPreference: () =>
              readTransactionNotificationPreference(database),
            canPost: canPostTransactionNotification,
            reserve: (reservation) =>
              reserveTerminalTransactionNotification(database, reservation),
            post: postTransactionNotification,
          });
        },
      });
      observer.start();
    };

    const appStateSubscription = AppState.addEventListener("change", (next) => {
      state = next;
      if (state !== "background") stop();
      void reconcile();
    });
    const unsubscribePreference = subscribeToTransactionNotificationPreference(
      () => void reconcile(),
    );
    void reconcile();
    return () => {
      live = false;
      generation += 1;
      appStateSubscription.remove();
      unsubscribePreference();
      stop();
    };
  }, [database]);

  return null;
}
