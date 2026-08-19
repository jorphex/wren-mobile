import { useFocusEffect } from "expo-router";
import type { SQLiteDatabase } from "expo-sqlite";
import { useCallback, useRef, useState } from "react";
import { AppState } from "react-native";

import { installAssetPortfolioLifecycle } from "./assetPortfolioLifecycle";
import { subscribeToChainRegistry } from "./chainRegistry";
import { subscribeToAccountRegistry } from "./accountRegistry";
import {
  EnabledAssetPortfoliosError,
  readEnabledAssetPortfolios,
  type EnabledAssetPortfoliosSnapshot,
} from "./enabledAssetPortfolios";

export type EnabledAssetPortfoliosViewState =
  | Readonly<{ phase: "loading"; portfolio?: never; message?: never }>
  | Readonly<{
      phase: "ready";
      portfolio: EnabledAssetPortfoliosSnapshot;
      message?: never;
    }>
  | Readonly<{
      phase: "error";
      portfolio?: never;
      message: string;
    }>;

/** Owns one all-enabled read only while its route scope is focused and active. */
export function useEnabledAssetPortfolios(
  database: SQLiteDatabase,
  active = true,
) {
  const [state, setState] = useState<EnabledAssetPortfoliosViewState>({
    phase: "loading",
  });
  const [revision, setRevision] = useState(0);
  const generation = useRef(0);
  const controller = useRef<AbortController | undefined>(undefined);
  const focused = useRef(false);

  const cancel = useCallback((withdraw: boolean) => {
    generation.current += 1;
    controller.current?.abort();
    controller.current = undefined;
    if (withdraw) setState({ phase: "loading" });
  }, []);

  const load = useCallback(async () => {
    const requestGeneration = ++generation.current;
    controller.current?.abort();
    const nextController = new AbortController();
    controller.current = nextController;
    if (!active || !focused.current || AppState.currentState !== "active") {
      nextController.abort();
      controller.current = undefined;
      setState({ phase: "loading" });
      return;
    }
    setState({ phase: "loading" });
    try {
      const portfolio = await readEnabledAssetPortfolios(database, {
        signal: nextController.signal,
      });
      if (
        requestGeneration === generation.current &&
        active &&
        focused.current &&
        AppState.currentState === "active"
      ) {
        setState({ phase: "ready", portfolio });
      }
    } catch (error) {
      if (
        requestGeneration !== generation.current ||
        !active ||
        !focused.current ||
        AppState.currentState !== "active" ||
        (error instanceof EnabledAssetPortfoliosError &&
          error.code === "cancelled")
      ) {
        return;
      }
      setState({
        phase: "error",
        message:
          error instanceof EnabledAssetPortfoliosError &&
          error.code === "authority-changed"
            ? "Accounts or networks changed. Refresh assets."
            : error instanceof EnabledAssetPortfoliosError &&
                error.code === "capacity-exceeded"
              ? "Disable some networks to load all assets."
              : "Assets could not be loaded.",
      });
    } finally {
      if (requestGeneration === generation.current) {
        controller.current = undefined;
      }
    }
  }, [active, database]);

  const refresh = useCallback(() => {
    if (active) setRevision((current) => current + 1);
  }, [active]);

  useFocusEffect(
    useCallback(() => {
      void revision;
      focused.current = true;
      if (!active) {
        cancel(true);
        return () => {
          focused.current = false;
          cancel(true);
        };
      }
      const lifecycle = installAssetPortfolioLifecycle(
        {
          readCurrentState: () => AppState.currentState,
          subscribe: (listener) => {
            const subscription = AppState.addEventListener("change", listener);
            return () => subscription.remove();
          },
        },
        {
          onActive: () => {
            if (focused.current) void load();
          },
          onInactive: () => cancel(true),
        },
      );
      const reloadAuthority = () => {
        if (!focused.current || AppState.currentState !== "active") return;
        cancel(true);
        void load();
      };
      const unsubscribeAccount = subscribeToAccountRegistry(reloadAuthority);
      const unsubscribeChain = subscribeToChainRegistry(reloadAuthority);
      lifecycle.sample();
      return () => {
        focused.current = false;
        lifecycle.remove();
        unsubscribeAccount();
        unsubscribeChain();
        cancel(true);
      };
    }, [active, cancel, load, revision]),
  );

  const visible = active ? state : ({ phase: "loading" } as const);
  return Object.freeze({ ...visible, refresh });
}
