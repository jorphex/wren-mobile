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

  const withdraw = useCallback(() => {
    generation.current += 1;
    setState({ phase: "loading" });
  }, []);

  const load = useCallback(async () => {
    const requestGeneration = ++generation.current;
    if (!active || !focused.current || AppState.currentState !== "active") {
      setState({ phase: "loading" });
      return;
    }
    setState({ phase: "loading" });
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
        withdraw();
        void load();
      });
      const appState = AppState.addEventListener("change", (nextState) => {
        if (nextState === "active") void load();
        else withdraw();
      });
      void load();
      return () => {
        focused.current = false;
        accountUnsubscribe();
        appState.remove();
        withdraw();
      };
    }, [load, withdraw]),
  );

  return state;
}
