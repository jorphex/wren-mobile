import { useFocusEffect } from "expo-router";
import type { SQLiteDatabase } from "expo-sqlite";
import { useCallback, useRef, useState } from "react";
import { AppState } from "react-native";

import type { AccountRegistrySnapshot } from "../adapters/sqlite/accountRegistry";
import {
  readAccountRegistry,
  subscribeToAccountRegistry,
} from "./accountRegistry";

export type AccountRegistryViewState =
  | Readonly<{ phase: "loading"; snapshot?: never; message?: never }>
  | Readonly<{
      phase: "ready";
      snapshot: AccountRegistrySnapshot;
      message?: never;
    }>
  | Readonly<{
      phase: "error";
      snapshot?: never;
      message: string;
    }>;

/** Focus/foreground-owned view of the one durable selected-account authority. */
export function useAccountRegistry(database: SQLiteDatabase, active = true) {
  const [state, setState] = useState<AccountRegistryViewState>({
    phase: "loading",
  });
  const generation = useRef(0);
  const focused = useRef(false);

  const cancel = useCallback((withdraw: boolean) => {
    generation.current += 1;
    if (withdraw) setState({ phase: "loading" });
  }, []);

  const load = useCallback(async () => {
    const requestGeneration = ++generation.current;
    if (!active || !focused.current || AppState.currentState !== "active") {
      setState({ phase: "loading" });
      return;
    }
    setState((current) =>
      current.phase === "ready" ? current : { phase: "loading" },
    );
    try {
      const snapshot = await readAccountRegistry(database);
      if (
        requestGeneration === generation.current &&
        active &&
        focused.current &&
        AppState.currentState === "active"
      ) {
        setState({ phase: "ready", snapshot });
      }
    } catch {
      if (
        requestGeneration === generation.current &&
        active &&
        focused.current &&
        AppState.currentState === "active"
      ) {
        setState({
          phase: "error",
          message: "Accounts could not be loaded.",
        });
      }
    }
  }, [active, database]);

  useFocusEffect(
    useCallback(() => {
      focused.current = true;
      const accountUnsubscribe = subscribeToAccountRegistry(() => {
        cancel(true);
        void load();
      });
      const appState = AppState.addEventListener("change", (nextState) => {
        if (nextState === "active") void load();
        else cancel(false);
      });
      void load();
      return () => {
        focused.current = false;
        accountUnsubscribe();
        appState.remove();
        cancel(false);
      };
    }, [cancel, load]),
  );

  return state;
}
