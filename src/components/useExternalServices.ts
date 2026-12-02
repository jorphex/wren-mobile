import AsyncStorage from "@react-native-async-storage/async-storage";
import { useEffect, useSyncExternalStore } from "react";

import { createExternalServicePreferences } from "../adapters/asyncStorage/externalServicePreferences";

export const externalServicePreferences =
  createExternalServicePreferences(AsyncStorage);

export function useExternalServices() {
  const { getSnapshot, load, subscribe } = externalServicePreferences;
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  useEffect(() => {
    if (getSnapshot().phase === "loading") void load();
  }, [getSnapshot, load]);
  return snapshot;
}
