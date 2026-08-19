import { useFocusEffect } from "expo-router";
import { useCallback, useRef, useState } from "react";
import { AppState } from "react-native";

import { installAssetPortfolioLifecycle } from "./assetPortfolioLifecycle";
import type { EnabledChainAssetPortfolio } from "./enabledAssetPortfolios";
import {
  EnabledAssetPortfolioPricesError,
  enabledAssetPortfolioPriceIdentity,
  readEnabledAssetPortfolioPrices,
  type EnabledAssetPortfolioPricesSnapshot,
} from "./enabledAssetPortfolioPrices";
import {
  batchedAssetPortfolioPendingAssetIds,
  batchedAssetPortfolioRequestedAssetIds,
} from "./assetPortfolioPriceBatches";

export const ENABLED_ASSET_PORTFOLIO_PRICE_REFRESH_MS = 5 * 60 * 1_000;

export type EnabledAssetPortfolioPricesViewState =
  | Readonly<{ phase: "idle" }>
  | Readonly<{
      phase: "loading";
      requestedAssetIds: readonly string[];
      chains?: EnabledAssetPortfolioPricesSnapshot["chains"];
    }>
  | Readonly<{
      phase: "error";
      requestedAssetIds: readonly string[];
    }>
  | Readonly<{
      phase: "ready";
      chains: EnabledAssetPortfolioPricesSnapshot["chains"];
    }>;

/** Owns all quote requests under one focused, foreground-only lifecycle. */
export function useEnabledAssetPortfolioPrices(
  portfolios: readonly EnabledChainAssetPortfolio[] | undefined,
  active = true,
) {
  const identity = enabledAssetPortfolioPriceIdentity(portfolios);
  const [state, setState] = useState<
    EnabledAssetPortfolioPricesViewState & Readonly<{ identity?: string }>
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
    const selected = portfolios;
    const requestIdentity = enabledAssetPortfolioPriceIdentity(selected);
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
    setState({
      phase: "loading",
      identity: requestIdentity,
      requestedAssetIds,
    });
    try {
      const snapshot = await readEnabledAssetPortfolioPrices(selected, {
        signal: nextController.signal,
        onProgress: (progress) => {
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
              requestedAssetIds: batchedAssetPortfolioPendingAssetIds(progress),
              chains: progress.chains,
            });
          }
        },
      });
      if (
        requestGeneration === generation.current &&
        active &&
        focused.current &&
        AppState.currentState === "active"
      ) {
        setState({
          phase: "ready",
          identity: requestIdentity,
          chains: snapshot.chains,
        });
      }
    } catch (error) {
      if (
        requestGeneration !== generation.current ||
        !active ||
        !focused.current ||
        AppState.currentState !== "active" ||
        (error instanceof EnabledAssetPortfolioPricesError &&
          error.code === "cancelled")
      ) {
        return;
      }
      setState({
        phase: "error",
        identity: requestIdentity,
        requestedAssetIds,
      });
    } finally {
      if (requestGeneration === generation.current) {
        controller.current = undefined;
        if (active && focused.current && AppState.currentState === "active") {
          timer.current = setTimeout(
            () => setRevision((current) => current + 1),
            ENABLED_ASSET_PORTFOLIO_PRICE_REFRESH_MS,
          );
        }
      }
    }
  }, [active, clearTimer, portfolios]);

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
      lifecycle.sample();
      return () => {
        focused.current = false;
        lifecycle.remove();
        cancel(true);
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
      : ({ phase: "idle" } as const);
  return Object.freeze({ ...visible, refresh });
}
