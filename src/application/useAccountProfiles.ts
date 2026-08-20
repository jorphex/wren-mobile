import { useFocusEffect } from "expo-router";
import type { SQLiteDatabase } from "expo-sqlite";
import { useCallback, useRef, useState } from "react";

import { listAccountProfiles } from "../adapters/sqlite/accountProfiles";
import type { Account } from "../domain/account";
import type { AccountProfile } from "../domain/accountProfile";
import { subscribeToAccountRegistry } from "./accountRegistryEvents";

const EMPTY_PROFILES: ReadonlyMap<Account["id"], AccountProfile> = new Map();

export function useAccountProfiles(database: SQLiteDatabase) {
  const [profiles, setProfiles] = useState(EMPTY_PROFILES);
  const generation = useRef(0);
  const focused = useRef(false);
  const load = useCallback(async () => {
    const request = ++generation.current;
    try {
      const next = await listAccountProfiles(database);
      if (focused.current && request === generation.current) setProfiles(next);
    } catch {
      if (focused.current && request === generation.current) {
        setProfiles(EMPTY_PROFILES);
      }
    }
  }, [database]);

  useFocusEffect(
    useCallback(() => {
      focused.current = true;
      void load();
      const unsubscribe = subscribeToAccountRegistry(() => void load());
      return () => {
        focused.current = false;
        generation.current += 1;
        unsubscribe();
      };
    }, [load]),
  );
  return profiles;
}
