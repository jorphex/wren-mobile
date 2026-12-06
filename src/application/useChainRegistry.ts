import type { SQLiteDatabase } from "expo-sqlite";
import { useCallback, useRef, useState } from "react";

import {
  readChainRegistry,
  subscribeToChainRegistry,
  type ChainRegistrySnapshot,
} from "./chainRegistry";
import { useWrenFocusEffect } from "../components/useWrenFocusEffect";

export type ChainRegistryViewState =
  | Readonly<{ phase: "loading"; snapshot?: never; message?: never }>
  | Readonly<{
      phase: "ready";
      snapshot: ChainRegistrySnapshot;
      message?: never;
    }>
  | Readonly<{
      phase: "error";
      snapshot?: never;
      message: string;
    }>;

/**
 * Keeps a focused route synchronized with the database-authoritative registry.
 * Notifications carry no state; every refresh rereads one validated snapshot.
 */
export function useChainRegistry(database: SQLiteDatabase) {
  const [state, setState] = useState<ChainRegistryViewState>({
    phase: "loading",
  });
  const [revision, setRevision] = useState(0);
  const generation = useRef(0);
  const focused = useRef(false);

  const load = useCallback(async (): Promise<
    ChainRegistrySnapshot | undefined
  > => {
    const requestGeneration = ++generation.current;
    setState((current) =>
      current.phase === "ready" ? current : { phase: "loading" },
    );
    try {
      const snapshot = await readChainRegistry(database);
      if (requestGeneration !== generation.current || !focused.current) {
        return undefined;
      }
      setState({ phase: "ready", snapshot });
      return snapshot;
    } catch {
      if (requestGeneration !== generation.current || !focused.current) {
        return undefined;
      }
      setState({
        phase: "error",
        message: "Networks could not be loaded.",
      });
      return undefined;
    }
  }, [database]);

  useWrenFocusEffect(
    useCallback(() => {
      void revision;
      focused.current = true;
      void load();
      const unsubscribe = subscribeToChainRegistry(() => {
        if (focused.current) void load();
      });
      return () => {
        focused.current = false;
        generation.current += 1;
        unsubscribe();
      };
    }, [load, revision]),
  );

  const refresh = useCallback(() => {
    setRevision((current) => current + 1);
  }, []);

  return Object.freeze({ ...state, refresh });
}
