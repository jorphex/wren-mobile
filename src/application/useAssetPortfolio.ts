import { useFocusEffect } from "expo-router";
import type { SQLiteDatabase } from "expo-sqlite";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";

import {
  readCachedAssetPortfolio,
  saveAssetBalanceObservations,
} from "../adapters/sqlite/assetBalanceObservations";
import { installAssetPortfolioLifecycle } from "./assetPortfolioLifecycle";
import { subscribeToChainRegistry } from "./chainRegistry";
import { subscribeToAccountRegistry } from "./accountRegistry";
import {
  AssetPortfolioError,
  readAssetPortfolio,
  readAssetPortfolioAuthority,
  type AssetPortfolioSnapshot,
} from "./assetPortfolio";

export {
  assetPortfolioCachedEvidenceKind,
  type AssetPortfolioCachedEvidenceKind,
} from "./assetPortfolioCachedEvidence";

export type AssetPortfolioViewState =
  | Readonly<{ phase: "loading"; portfolio?: never; message?: never }>
  | Readonly<{
      phase: "ready";
      portfolio: AssetPortfolioSnapshot;
      cached: boolean;
      message?: never;
    }>
  | Readonly<{
      phase: "error";
      portfolio?: never;
      message: string;
    }>;

/**
 * Owns one focused/foreground refresh generation. Backgrounding aborts work
 * while retaining exact presentation evidence; authority changes withdraw it.
 */
export function useAssetPortfolio(database: SQLiteDatabase, active = true) {
  const [state, setState] = useState<AssetPortfolioViewState>({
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
    let cachedPublished = false;
    try {
      const authority = await readAssetPortfolioAuthority(database);
      const cached = await readCachedAssetPortfolio(database, authority);
      if (
        cached &&
        requestGeneration === generation.current &&
        active &&
        focused.current &&
        AppState.currentState === "active"
      ) {
        cachedPublished = true;
        setState({ phase: "ready", portfolio: cached, cached: true });
      }
    } catch {
      // Corrupt or mismatched presentation cache is ignored, never authoritative.
    }
    if (!cachedPublished) setState({ phase: "loading" });
    try {
      const portfolio = await readAssetPortfolio(database, {
        signal: nextController.signal,
      });
      if (
        requestGeneration === generation.current &&
        active &&
        focused.current &&
        AppState.currentState === "active"
      ) {
        try {
          await saveAssetBalanceObservations(database, portfolio);
        } catch {
          // Fresh network evidence remains usable if presentation caching fails.
        }
        if (
          requestGeneration === generation.current &&
          active &&
          focused.current &&
          AppState.currentState === "active"
        ) {
          setState({ phase: "ready", portfolio, cached: false });
        }
      }
    } catch (error) {
      if (
        requestGeneration !== generation.current ||
        !active ||
        !focused.current ||
        AppState.currentState !== "active" ||
        (error instanceof AssetPortfolioError && error.code === "cancelled")
      ) {
        return;
      }
      if (!cachedPublished) {
        setState({
          phase: "error",
          message:
            error instanceof AssetPortfolioError &&
            error.code === "authority-changed"
              ? "Account or network changed. Refresh assets."
              : "Assets could not be loaded.",
        });
      }
    } finally {
      if (requestGeneration === generation.current) {
        controller.current = undefined;
      }
    }
  }, [active, database]);

  const refresh = useCallback(() => {
    if (active) setRevision((current) => current + 1);
  }, [active]);

  const invalidateAuthority = useCallback(() => {
    // This remains mounted while the route is blurred, so a changed account, chain, or endpoint
    // cannot reappear as an apparently current cached Home portfolio on the next focus.
    cancel(true);
    if (focused.current && active && AppState.currentState === "active") {
      void load();
    }
  }, [active, cancel, load]);

  useEffect(() => {
    const unsubscribeAccount = subscribeToAccountRegistry(invalidateAuthority);
    const unsubscribeChain = subscribeToChainRegistry(invalidateAuthority);
    return () => {
      unsubscribeAccount();
      unsubscribeChain();
    };
  }, [invalidateAuthority]);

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
          onInactive: () => cancel(false),
        },
      );
      lifecycle.sample();
      return () => {
        focused.current = false;
        lifecycle.remove();
        cancel(false);
      };
    }, [active, cancel, load, revision]),
  );

  const visible = active ? state : ({ phase: "loading" } as const);
  return Object.freeze({ ...visible, refresh });
}
