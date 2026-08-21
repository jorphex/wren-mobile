import * as LocalAuthentication from "expo-local-authentication";
import type { SQLiteDatabase } from "expo-sqlite";
import { useCallback, useEffect, useRef, useState } from "react";

import {
  readAppPrivacyCoverPreference,
  setAppPrivacyCoverPreference,
  subscribeToAppPrivacyCoverPreference,
} from "../../adapters/sqlite/appPrivacyCoverPreferences";
import type { AppPrivacyCoverPreference } from "../../domain/appPrivacyCover";

/** A persisted, presentation-only local privacy preference. */
export function useAppPrivacyCoverPreference(database: SQLiteDatabase) {
  const [preference, setPreference] = useState<AppPrivacyCoverPreference>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const generation = useRef(0);

  const refresh = useCallback(async () => {
    const current = ++generation.current;
    try {
      const next = await readAppPrivacyCoverPreference(database);
      if (current !== generation.current) return;
      setPreference(next);
      setError(undefined);
    } catch {
      if (current !== generation.current) return;
      // Unknown preference is handled as covered when Wren next becomes inactive.
      setPreference(undefined);
      setError("Privacy cover settings could not be read.");
    }
  }, [database]);

  useEffect(() => {
    queueMicrotask(() => void refresh());
    const unsubscribe = subscribeToAppPrivacyCoverPreference(
      () => void refresh(),
    );
    return () => {
      generation.current += 1;
      unsubscribe();
    };
  }, [refresh]);

  const setEnabled = useCallback(
    async (enabled: boolean) => {
      if (saving) return;
      setSaving(true);
      try {
        if (enabled) {
          const authorization = await LocalAuthentication.authenticateAsync({
            biometricsSecurityLevel: "strong",
            cancelLabel: "Cancel",
            promptMessage: "Turn on Wren privacy cover",
          });
          if (!authorization.success) {
            setError("Authenticate to turn on privacy cover.");
            return;
          }
        }
        const next = await setAppPrivacyCoverPreference(
          database,
          enabled ? "on" : "off",
        );
        setPreference(next);
        setError(undefined);
      } catch {
        setError("Could not save privacy cover preference.");
      } finally {
        setSaving(false);
      }
    },
    [database, saving],
  );

  return Object.freeze({
    enabled: preference === "on",
    error,
    loaded: preference !== undefined,
    saving,
    setEnabled,
  });
}
