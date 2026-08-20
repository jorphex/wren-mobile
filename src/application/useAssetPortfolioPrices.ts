import { useFocusEffect } from "expo-router";
import type { SQLiteDatabase } from "expo-sqlite";
import { useCallback, useRef, useState } from "react";
import { AppState } from "react-native";

import {
  readCachedAssetPortfolioPrices,
  saveAssetPriceObservations,
} from "../adapters/sqlite/assetPriceObservations";

import {
  batchedAssetPortfolioPriceIdentity,
  batchedAssetPortfolioPendingAssetIds,
  batchedAssetPortfolioRequestedAssetIds,
  BatchedAssetPortfolioPricesError,
  readBatchedAssetPortfolioPrices,
  type BatchedAssetPortfolioPriceSnapshot,
} from "./assetPortfolioPriceBatches";
import { installAssetPortfolioLifecycle } from "./assetPortfolioLifecycle";
import type { AssetPortfolioSnapshot } from "./assetPortfolio";

export const ASSET_PORTFOLIO_PRICE_REFRESH_MS = 5 * 60 * 1_000;

export type AssetPortfolioPriceViewState =
  | Readonly<{ phase: "idle" }>
  | Readonly<{
      phase: "loading";
      requestedAssetIds: readonly string[];
      snapshot?: BatchedAssetPortfolioPriceSnapshot;
      cached?: boolean;
    }>
  | Readonly<{
      phase: "error";
      requestedAssetIds: readonly string[];
    }>
  | Readonly<{
      phase: "ready";
      snapshot: BatchedAssetPortfolioPriceSnapshot;
      cached: boolean;
    }>;

/**
 * Owns one focused, foreground-only portfolio quote. The call is account-free:
 * only public identifiers for assets with proven nonzero balances leave Wren.
 */
export function useAssetPortfolioPrices(
  database: SQLiteDatabase,
  portfolio: AssetPortfolioSnapshot | undefined,
  active = true,
) {
  const portfolios = portfolio ? Object.freeze([portfolio]) : undefined;
  const identity = batchedAssetPortfolioPriceIdentity(portfolios);
  const [state, setState] = useState<
    AssetPortfolioPriceViewState & Readonly<{ identity?: string }>
  >({ phase: "idle" });
  const [revision, setRevision] = useState(0);
  const generation = useRef(0);
  const focused = useRef(false);
  const controller = useRef<AbortController | undefined>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const clearTimer = useCallback(() => {
    if (timer.current !== undefined) clearTimeout(timer.current);
    timer.current = undefined;
  }, []);

  const cancel = useCallback(
    (withdraw: boolean) => {
      generation.current += 1;
      clearTimer();
      controller.current?.abort();
      controller.current = undefined;
      if (withdraw) setState({ phase: "idle" });
    },
    [clearTimer],
  );

  const load = useCallback(async () => {
    const selected = portfolio ? Object.freeze([portfolio]) : undefined;
    const requestIdentity = batchedAssetPortfolioPriceIdentity(selected);
    const requestedAssetIds = batchedAssetPortfolioRequestedAssetIds(selected);
    const requestGeneration = ++generation.current;
    clearTimer();
    controller.current?.abort();
    controller.current = undefined;
    if (
      !active ||
      !selected ||
      !requestIdentity ||
      !focused.current ||
      AppState.currentState !== "active"
    ) {
      setState({ phase: "idle" });
      return;
    }

    const nextController = new AbortController();
    controller.current = nextController;
    let cachedPublished = false;
    try {
      const cached = await readCachedAssetPortfolioPrices(
        database,
        selected[0]!,
      );
      if (
        cached &&
        requestGeneration === generation.current &&
        active &&
        focused.current &&
        AppState.currentState === "active"
      ) {
        cachedPublished = true;
        setState({
          phase: "loading",
          identity: requestIdentity,
          requestedAssetIds,
          snapshot: cached,
          cached: true,
        });
      }
    } catch {
      // Corrupt or mismatched price cache is presentation-only and ignored.
    }
    setState((current) => ({
      phase: "loading",
      identity: requestIdentity,
      requestedAssetIds,
      ...(current.identity === requestIdentity &&
      (current.phase === "ready" || current.phase === "loading") &&
      current.snapshot
        ? { snapshot: current.snapshot, cached: current.cached }
        : {}),
    }));
    const publishProgress = (snapshot: BatchedAssetPortfolioPriceSnapshot) => {
      if (
        requestGeneration === generation.current &&
        active &&
        focused.current &&
        AppState.currentState === "active" &&
        !nextController.signal.aborted
      ) {
        setState({
          phase: "loading",
          identity: requestIdentity,
          requestedAssetIds: batchedAssetPortfolioPendingAssetIds(snapshot),
          snapshot,
          cached: false,
        });
      }
    };
    try {
      const snapshot = await readBatchedAssetPortfolioPrices(selected, {
        signal: nextController.signal,
        onProgress: publishProgress,
      });
      if (
        requestGeneration === generation.current &&
        active &&
        focused.current &&
        AppState.currentState === "active"
      ) {
        try {
          await saveAssetPriceObservations(database, snapshot);
        } catch {
          // Fresh quotes remain usable if presentation caching fails.
        }
        if (
          requestGeneration === generation.current &&
          active &&
          focused.current &&
          AppState.currentState === "active"
        ) {
          setState({
            phase: "ready",
            identity: requestIdentity,
            snapshot,
            cached: false,
          });
        }
      }
    } catch (error) {
      if (
        requestGeneration !== generation.current ||
        !active ||
        !focused.current ||
        AppState.currentState !== "active" ||
        (error instanceof BatchedAssetPortfolioPricesError &&
          error.code === "cancelled")
      ) {
        return;
      }
      if (!cachedPublished) {
        setState({
          phase: "error",
          identity: requestIdentity,
          requestedAssetIds,
        });
      }
    } finally {
      if (requestGeneration === generation.current) {
        controller.current = undefined;
        if (active && focused.current && AppState.currentState === "active") {
          timer.current = setTimeout(
            () => setRevision((current) => current + 1),
            ASSET_PORTFOLIO_PRICE_REFRESH_MS,
          );
        }
      }
    }
  }, [active, clearTimer, database, portfolio]);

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

  const visible =
    active && identity
      ? state.identity === identity
        ? state
        : {
            phase: "loading" as const,
            requestedAssetIds:
              batchedAssetPortfolioRequestedAssetIds(portfolios),
          }
      : { phase: "idle" as const };
  return Object.freeze({ ...visible, refresh });
}
