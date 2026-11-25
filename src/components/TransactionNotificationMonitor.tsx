import * as Notifications from "expo-notifications";
import { useNavigationContainerRef } from "expo-router";
import { useEffect, useRef } from "react";
import { AppState } from "react-native";

import { usePublicDatabase } from "./PublicDatabaseProvider";
import {
  readTransactionNotificationPreference,
  reserveTerminalTransactionNotification,
  subscribeToTransactionNotificationPreference,
} from "../adapters/sqlite/transactionNotificationPreference";
import {
  recordConfirmedRecentRecipient,
  recentRecipientsEnabled,
  subscribeToRecentRecipients,
} from "../adapters/sqlite/recentRecipients";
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
import { confirmedLocalSendRecentRecipient } from "../application/confirmedRecentRecipient";
import { navigationSingleFlight } from "../application/navigationSingleFlight";
import { useSingleNavigation } from "./useSingleNavigation";

/**
 * Best-effort local monitoring while this process can run in the background.
 * It is not a remote push service and makes no delivery guarantee.
 */
export function TransactionNotificationMonitor() {
  const database = usePublicDatabase();
  const navigation = useNavigationContainerRef();
  const navigateOnce = useSingleNavigation();
  const lastResponse = Notifications.useLastNotificationResponse();
  const handledResponse = useRef<Notifications.NotificationResponse>(undefined);

  useEffect(() => installTransactionNotificationHandler(), []);

  useEffect(() => {
    if (!lastResponse || handledResponse.current === lastResponse) return;
    const data = lastResponse.notification.request.content.data;
    if (
      lastResponse.actionIdentifier !==
        Notifications.DEFAULT_ACTION_IDENTIFIER ||
      !isLocalTransactionNotificationData(data)
    ) {
      return;
    }
    let live = true;
    const open = () => {
      if (
        !live ||
        handledResponse.current === lastResponse ||
        AppState.currentState !== "active" ||
        !navigation.isReady()
      )
        return;
      if (navigateOnce(data.route)) {
        handledResponse.current = lastResponse;
        void Notifications.clearLastNotificationResponseAsync().catch(
          () => undefined,
        );
      }
    };
    const ready = navigation.addListener("ready", open);
    const idle = navigationSingleFlight.subscribeToIdle(() =>
      queueMicrotask(open),
    );
    const app = AppState.addEventListener("change", open);
    open();
    return () => {
      live = false;
      ready();
      idle();
      app.remove();
    };
  }, [lastResponse, navigateOnce, navigation]);

  useEffect(() => {
    let live = true;
    let generation = 0;
    let state = AppState.currentState;
    let observer: ActivityTimelineObserver | undefined;
    let cycleController: AbortController | undefined;
    let notificationPostingEnabled = false;

    const stop = () => {
      cycleController?.abort();
      cycleController = undefined;
      observer?.stop();
      observer = undefined;
    };
    const reconcile = async () => {
      const expected = ++generation;
      if (state !== "active" && state !== "background") {
        stop();
        return;
      }
      let notificationEnabled = false;
      let recipientEnabled = false;
      try {
        recipientEnabled = await recentRecipientsEnabled(database);
        if (state === "background") {
          notificationEnabled =
            (await readTransactionNotificationPreference(database))
              .preference === "on";
          if (notificationEnabled) {
            notificationEnabled = await canPostTransactionNotification();
          }
        }
      } catch {
        notificationEnabled = false;
        recipientEnabled = false;
      }
      if (
        !live ||
        expected !== generation ||
        (state !== "active" && state !== "background")
      ) {
        return;
      }
      notificationPostingEnabled = notificationEnabled;
      if (!recipientEnabled && !notificationEnabled) {
        stop();
        return;
      }
      if (observer) return;
      observer = createActivityTimelineObserver({
        database,
        async onFreshConfirmedLocalSend(operation, observed) {
          const recipient = confirmedLocalSendRecentRecipient(
            operation,
            observed,
          );
          if (recipient) {
            await recordConfirmedRecentRecipient(
              database,
              recipient,
              observed.confirmedAt,
              operation.updatedAt,
            );
          }
        },
        publish(snapshot) {
          if (snapshot.phase !== "ready" && snapshot.phase !== "stale") return;
          if (state !== "background" || !notificationPostingEnabled) return;
          const controller = new AbortController();
          cycleController?.abort();
          cycleController = controller;
          void processTransactionNotificationCycle(snapshot, state, {
            readPreference: () =>
              readTransactionNotificationPreference(database),
            canPost: canPostTransactionNotification,
            reserve: (reservation) =>
              reserveTerminalTransactionNotification(database, reservation),
            post: postTransactionNotification,
            isBackground: () =>
              state === "background" && notificationPostingEnabled,
            signal: controller.signal,
          }).finally(() => {
            if (cycleController === controller) cycleController = undefined;
          });
        },
      });
      observer.start();
    };

    const appStateSubscription = AppState.addEventListener("change", (next) => {
      state = next;
      stop();
      void reconcile();
    });
    const unsubscribePreference = subscribeToTransactionNotificationPreference(
      () => void reconcile(),
    );
    const unsubscribeRecentRecipients = subscribeToRecentRecipients(
      () => void reconcile(),
    );
    void reconcile();
    return () => {
      live = false;
      generation += 1;
      appStateSubscription.remove();
      unsubscribePreference();
      unsubscribeRecentRecipients();
      stop();
    };
  }, [database]);

  return null;
}
