import type { SQLiteDatabase } from "expo-sqlite";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";

import { listAccountProfiles } from "../adapters/sqlite/accountProfiles";
import type { Account } from "../domain/account";
import type { AccountProfile } from "../domain/accountProfile";
import { subscribeToAccountRegistry } from "./accountRegistryEvents";
import { subscribeToAccountProfiles } from "./accountProfileEvents";
import { useWrenFocusEffect } from "../components/useWrenFocusEffect";

const EMPTY_PROFILES: ReadonlyMap<Account["id"], AccountProfile> = new Map();

export function useAccountProfiles(database: SQLiteDatabase) {
  const [profiles, setProfiles] = useState(EMPTY_PROFILES);
  const generation = useRef(0);
  const focused = useRef(false);
  const dirty = useRef(true);
  const load = useCallback(async () => {
    if (!focused.current || AppState.currentState !== "active") {
      dirty.current = true;
      return;
    }
    const request = ++generation.current;
    try {
      const next = await listAccountProfiles(database);
      if (
        focused.current &&
        AppState.currentState === "active" &&
        request === generation.current
      ) {
        dirty.current = false;
        setProfiles(next);
      }
    } catch {
      if (focused.current && request === generation.current) {
        // A transient presentation read must not replace saved labels with generic names.
        // Focus and registry/profile notifications provide bounded retries.
      }
    }
  }, [database]);

  useEffect(() => {
    const invalidate = () => {
      generation.current += 1;
      dirty.current = true;
      if (focused.current && AppState.currentState === "active") void load();
    };
    const unsubscribeRegistry = subscribeToAccountRegistry(invalidate);
    const unsubscribeProfiles = subscribeToAccountProfiles(invalidate);
    const appState = AppState.addEventListener("change", (nextState) => {
      if (nextState === "active" && focused.current && dirty.current) {
        void load();
      }
    });
    return () => {
      generation.current += 1;
      unsubscribeRegistry();
      unsubscribeProfiles();
      appState.remove();
    };
  }, [load]);

  useWrenFocusEffect(
    useCallback(() => {
      focused.current = true;
      if (dirty.current) void load();
      return () => {
        focused.current = false;
        generation.current += 1;
      };
    }, [load]),
  );
  return profiles;
}
