import type { SQLiteDatabase } from "expo-sqlite";
import { useCallback, useRef, useState } from "react";
import { AppState } from "react-native";

import {
  createActivityTimelineObserver,
  PRIVATE_ACTIVITY_TIMELINE_SNAPSHOT,
  type ActivityTimelineObserver,
  type ActivityTimelineSnapshot,
} from "./activityTimeline";
import { useWrenFocusEffect } from "../components/useWrenFocusEffect";

/**
 * Owns Activity observation only while its route is focused and foregrounded.
 * Losing either condition cancels reads and withdraws public activity from UI.
 */
export function useActivityTimeline(database: SQLiteDatabase) {
  const [snapshot, setSnapshot] = useState<ActivityTimelineSnapshot>(
    PRIVATE_ACTIVITY_TIMELINE_SNAPSHOT,
  );
  const [refreshing, setRefreshing] = useState(false);
  const observerRef = useRef<ActivityTimelineObserver | undefined>(undefined);

  useWrenFocusEffect(
    useCallback(() => {
      let focused = true;
      const observer = createActivityTimelineObserver({
        database,
        publish(next) {
          if (focused) setSnapshot(next);
        },
      });
      observerRef.current = observer;

      const reconcileVisibility = (state: string | null) => {
        if (!focused || state !== "active") observer.stop();
        else observer.start();
      };
      const subscription = AppState.addEventListener(
        "change",
        reconcileVisibility,
      );
      // Subscribe before sampling so a background transition cannot fall
      // between the initial sample and listener registration.
      reconcileVisibility(AppState.currentState);

      return () => {
        subscription.remove();
        observer.stop();
        // Let the synchronous private withdrawal reach state before closing
        // this route's publication fence.
        focused = false;
        setRefreshing(false);
        if (observerRef.current === observer) observerRef.current = undefined;
      };
    }, [database]),
  );

  const refresh = useCallback(async () => {
    const observer = observerRef.current;
    if (!observer) return;
    setRefreshing(true);
    try {
      await observer.refresh();
    } finally {
      if (observerRef.current === observer) setRefreshing(false);
    }
  }, []);
  return { ...snapshot, refresh, refreshing };
}
