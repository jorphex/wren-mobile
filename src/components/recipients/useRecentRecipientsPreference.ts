import type { SQLiteDatabase } from "expo-sqlite";
import { useCallback, useEffect, useRef, useState } from "react";

import {
  recentRecipientsEnabled,
  setRecentRecipientsEnabled,
  subscribeToRecentRecipients,
} from "../../adapters/sqlite/recentRecipients";

/** Local opt-in only; switching off also atomically erases retained addresses. */
export function useRecentRecipientsPreference(database: SQLiteDatabase) {
  const [enabled, setEnabled] = useState<boolean>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const generation = useRef(0);

  const refresh = useCallback(async () => {
    const current = ++generation.current;
    try {
      const next = await recentRecipientsEnabled(database);
      if (current !== generation.current) return;
      setEnabled(next);
      setError(undefined);
    } catch {
      if (current !== generation.current) return;
      setEnabled(undefined);
      setError("Recent recipient preference could not be read.");
    }
  }, [database]);

  useEffect(() => {
    queueMicrotask(() => void refresh());
    const unsubscribe = subscribeToRecentRecipients(() => void refresh());
    return () => {
      generation.current += 1;
      unsubscribe();
    };
  }, [refresh]);

  const set = useCallback(
    async (next: boolean) => {
      if (saving) return;
      setSaving(true);
      try {
        await setRecentRecipientsEnabled(database, next);
        setEnabled(next);
        setError(undefined);
      } catch {
        setError("Recent recipient preference could not be saved.");
      } finally {
        setSaving(false);
      }
    },
    [database, saving],
  );

  return Object.freeze({
    enabled: enabled === true,
    loaded: enabled !== undefined,
    saving,
    error,
    setEnabled: set,
  });
}
