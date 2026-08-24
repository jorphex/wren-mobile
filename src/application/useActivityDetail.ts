import type { SQLiteDatabase } from "expo-sqlite";
import { useCallback, useRef, useState } from "react";
import { AppState } from "react-native";

import {
  createActivityDetailObserver,
  LOADING_ACTIVITY_DETAIL_SNAPSHOT,
  type ActivityDetailObserver,
  type ActivityDetailSnapshot,
} from "./activityDetail";
import { useWrenFocusEffect } from "../components/useWrenFocusEffect";

/**
 * Keeps one operation's public projection only while its route is focused and
 * Wren is foregrounded. The observer owns cancellation and late-result fences.
 */
export function useActivityDetail(
  database: SQLiteDatabase,
  operationId: string,
) {
  const [snapshot, setSnapshot] = useState<ActivityDetailSnapshot>(
    LOADING_ACTIVITY_DETAIL_SNAPSHOT,
  );
  const [refreshing, setRefreshing] = useState(false);
  const observerRef = useRef<ActivityDetailObserver | undefined>(undefined);

  useWrenFocusEffect(
    useCallback(() => {
      let focused = true;
      const observer = createActivityDetailObserver({
        database,
        operationId,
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
      // Subscribe before sampling so a background event cannot race the first read.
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
    }, [database, operationId]),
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
