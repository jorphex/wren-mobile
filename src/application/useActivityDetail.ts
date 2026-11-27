import type { SQLiteDatabase } from "expo-sqlite";
import { useCallback, useEffect, useRef, useState } from "react";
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
  operationId: string | undefined,
) {
  const { observe, result } = useActivityDetailObservation(
    database,
    operationId,
  );
  useWrenFocusEffect(observe);
  return result;
}

/** Observes the operation while an app-shell notice is mounted and foregrounded. */
export function useForegroundActivityDetail(
  database: SQLiteDatabase,
  operationId: string | undefined,
) {
  const { observe, result } = useActivityDetailObservation(
    database,
    operationId,
  );
  useEffect(observe, [observe]);
  return result;
}

function useActivityDetailObservation(
  database: SQLiteDatabase,
  operationId: string | undefined,
) {
  const [snapshot, setSnapshot] = useState<ActivityDetailSnapshot>(
    LOADING_ACTIVITY_DETAIL_SNAPSHOT,
  );
  const [refreshing, setRefreshing] = useState(false);
  const observerRef = useRef<ActivityDetailObserver | undefined>(undefined);

  const observe = useCallback(() => {
    if (operationId === undefined) return;
    let observing = true;
    const observer = createActivityDetailObserver({
      database,
      operationId,
      publish(next) {
        if (observing) setSnapshot(next);
      },
    });
    observerRef.current = observer;

    const reconcileVisibility = (state: string | null) => {
      if (!observing || state !== "active") observer.stop();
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
      // Let the observer publish the private snapshot before stopping updates.
      observing = false;
      setRefreshing(false);
      if (observerRef.current === observer) observerRef.current = undefined;
    };
  }, [database, operationId]);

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

  return { observe, result: { ...snapshot, refresh, refreshing } };
}
