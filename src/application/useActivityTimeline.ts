import type { SQLiteDatabase } from "expo-sqlite";
import { useCallback, useEffect, useRef, useState } from "react";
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
 * Tab blur pauses polling but keeps the last foreground publication in memory;
 * app backgrounding still withdraws it and clears retained live evidence.
 */
export function useActivityTimeline(database: SQLiteDatabase) {
  const [snapshot, setSnapshot] = useState<ActivityTimelineSnapshot>(
    PRIVATE_ACTIVITY_TIMELINE_SNAPSHOT,
  );
  const [refreshing, setRefreshing] = useState(false);
  const mountedRef = useRef(true);
  const focusedRef = useRef(false);
  const observerRef = useRef<ActivityTimelineObserver | null>(null);

  useEffect(() => {
    let subscribed = true;
    mountedRef.current = true;
    const observer = createActivityTimelineObserver({
      database,
      publish(next) {
        if (subscribed) setSnapshot(next);
      },
    });
    observerRef.current = observer;
    if (focusedRef.current && AppState.currentState === "active") {
      observer.start();
    }
    return () => {
      subscribed = false;
      mountedRef.current = false;
      observer.stop();
      observerRef.current = null;
    };
  }, [database]);

  useWrenFocusEffect(
    useCallback(() => {
      focusedRef.current = true;
      if (AppState.currentState === "active") observerRef.current?.start();

      return () => {
        focusedRef.current = false;
        observerRef.current?.pause();
        setRefreshing(false);
      };
    }, []),
  );

  useEffect(() => {
    const reconcileVisibility = (state: string | null) => {
      if (state !== "active") {
        observerRef.current?.stop();
        setRefreshing(false);
      } else if (focusedRef.current) {
        observerRef.current?.start();
      }
    };
    const subscription = AppState.addEventListener(
      "change",
      reconcileVisibility,
    );
    reconcileVisibility(AppState.currentState);
    return () => subscription.remove();
  }, []);

  const refresh = useCallback(async (afterCurrent = false) => {
    if (!focusedRef.current || AppState.currentState !== "active") return;
    const observer = observerRef.current;
    if (!observer) return;
    setRefreshing(true);
    try {
      await observer.refresh(afterCurrent);
    } finally {
      if (mountedRef.current) setRefreshing(false);
    }
  }, []);
  return { ...snapshot, refresh, refreshing };
}
