import type { SQLiteDatabase } from "expo-sqlite";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";

import type { AccountRegistrySnapshot } from "../adapters/sqlite/accountRegistry";
import {
  readAccountRegistry,
  subscribeToAccountRegistry,
} from "./accountRegistry";
import { useWrenFocusEffect } from "../components/useWrenFocusEffect";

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
      if (!active) setState({ phase: "loading" });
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

  useEffect(() => {
    const accountUnsubscribe = subscribeToAccountRegistry(() => {
      const visible = focused.current && AppState.currentState === "active";
      cancel(visible);
      if (visible) void load();
    });
    const appState = AppState.addEventListener("change", (nextState) => {
      if (nextState === "active" && focused.current) void load();
      else cancel(false);
    });
    return () => {
      accountUnsubscribe();
      appState.remove();
      cancel(false);
    };
  }, [cancel, load]);

  useWrenFocusEffect(
    useCallback(() => {
      focused.current = true;
      void load();
      return () => {
        focused.current = false;
        cancel(false);
      };
    }, [cancel, load]),
  );

  const refresh = useCallback(() => {
    if (active) void load();
  }, [active, load]);

  return { ...state, refresh };
}
