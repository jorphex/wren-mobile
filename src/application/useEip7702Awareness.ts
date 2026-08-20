import { useFocusEffect } from "expo-router";
import type { SQLiteDatabase } from "expo-sqlite";
import { useCallback, useRef, useState } from "react";
import { AppState } from "react-native";

import type { Account } from "../domain/account";
import type { Eip7702AwarenessObservation } from "../domain/eip7702Awareness";
import { subscribeToAccountRegistry } from "./accountRegistry";
import { subscribeToChainRegistry } from "./chainRegistry";
import { readEip7702Awareness } from "./eip7702Awareness";

export type Eip7702AwarenessViewState =
  | Readonly<{ readonly phase: "private" | "loading" }>
  | Readonly<{
      readonly phase: "ready";
      readonly observation: Eip7702AwarenessObservation;
    }>
  | Readonly<{ readonly phase: "unavailable" }>;

/** Focus- and foreground-owned awareness; blur/background withdraws observations. */
export function useEip7702Awareness(
  database: SQLiteDatabase,
  accountId: Account["id"] | undefined,
) {
  const [state, setState] = useState<Eip7702AwarenessViewState>({
    phase: "private",
  });
  const generation = useRef(0);
  const focused = useRef(false);
  const controller = useRef<AbortController | undefined>(undefined);

  const withdraw = useCallback((phase: "private" | "loading") => {
    generation.current += 1;
    controller.current?.abort();
    controller.current = undefined;
    setState({ phase });
  }, []);

  const load = useCallback(async () => {
    const requestGeneration = ++generation.current;
    controller.current?.abort();
    const nextController = new AbortController();
    controller.current = nextController;
    if (!accountId || !focused.current || AppState.currentState !== "active") {
      setState({ phase: "private" });
      return;
    }
    setState({ phase: "loading" });
    try {
      const observation = await readEip7702Awareness(database, accountId, {
        signal: nextController.signal,
      });
      if (
        requestGeneration === generation.current &&
        focused.current &&
        AppState.currentState === "active" &&
        !nextController.signal.aborted
      ) {
        setState({ phase: "ready", observation });
      }
    } catch {
      if (
        requestGeneration === generation.current &&
        focused.current &&
        AppState.currentState === "active" &&
        !nextController.signal.aborted
      ) {
        setState({ phase: "unavailable" });
      }
    } finally {
      if (requestGeneration === generation.current)
        controller.current = undefined;
    }
  }, [accountId, database]);

  useFocusEffect(
    useCallback(() => {
      focused.current = true;
      const accounts = subscribeToAccountRegistry(() => void load());
      const chains = subscribeToChainRegistry(() => void load());
      const lifecycle = AppState.addEventListener("change", (next) => {
        if (next === "active") void load();
        else withdraw("private");
      });
      void load();
      return () => {
        focused.current = false;
        accounts();
        chains();
        lifecycle.remove();
        withdraw("private");
      };
    }, [load, withdraw]),
  );

  return state;
}
