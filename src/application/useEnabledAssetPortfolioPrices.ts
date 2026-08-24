import { useCallback, useRef, useState } from "react";
import { AppState } from "react-native";

import { installAssetPortfolioLifecycle } from "./assetPortfolioLifecycle";
import {
  type EnabledAssetPortfolioPricesPresentationState,
  useAssetPortfolioPresentationSnapshot,
  useAssetPortfolioPresentationStore,
} from "./assetPortfolioPresentation";
import type { EnabledChainAssetPortfolio } from "./enabledAssetPortfolios";
import {
  EnabledAssetPortfolioPricesError,
  enabledAssetPortfolioPriceIdentity,
  readEnabledAssetPortfolioPrices,
} from "./enabledAssetPortfolioPrices";
import {
  batchedAssetPortfolioPendingAssetIds,
  batchedAssetPortfolioRequestedAssetIds,
} from "./assetPortfolioPriceBatches";
import { useWrenFocusEffect } from "../components/useWrenFocusEffect";

export const ENABLED_ASSET_PORTFOLIO_PRICE_REFRESH_MS = 5 * 60 * 1_000;

export type EnabledAssetPortfolioPricesViewState =
  EnabledAssetPortfolioPricesPresentationState;

/** Owns all quote requests under one focused, foreground-only lifecycle. */
export function useEnabledAssetPortfolioPrices(
  portfolios: readonly EnabledChainAssetPortfolio[] | undefined,
  active = true,
) {
  const identity = enabledAssetPortfolioPriceIdentity(portfolios);
  const presentation = useAssetPortfolioPresentationStore();
  const shared = useAssetPortfolioPresentationSnapshot();
  const state = identity
    ? (shared.enabledPrices.get(identity) ?? ({ phase: "idle" } as const))
    : ({ phase: "idle" } as const);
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
      // Quotes remain reusable only under their exact public identity.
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
      return;
    }
    const nextController = new AbortController();
    controller.current = nextController;
    const current = presentation
      .getSnapshot()
      .enabledPrices.get(requestIdentity);
    presentation.publishEnabledPrices(requestIdentity, {
      phase: "loading",
      requestedAssetIds,
      ...(current &&
      (current.phase === "ready" || current.phase === "loading") &&
      current.chains
        ? { chains: current.chains }
        : {}),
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
            presentation.publishEnabledPrices(requestIdentity, {
              phase: "loading",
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
        presentation.publishEnabledPrices(requestIdentity, {
          phase: "ready",
          chains: snapshot.chains,
          stale: false,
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
      const current = presentation
        .getSnapshot()
        .enabledPrices.get(requestIdentity);
      if (
        current &&
        (current.phase === "ready" || current.phase === "loading") &&
        current.chains
      ) {
        presentation.publishEnabledPrices(requestIdentity, {
          phase: "ready",
          chains: current.chains,
          stale: true,
        });
      } else {
        presentation.publishEnabledPrices(requestIdentity, {
          phase: "error",
          requestedAssetIds,
        });
      }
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
  }, [active, clearTimer, portfolios, presentation]);

  const refresh = useCallback(() => {
    if (active) setRevision((current) => current + 1);
  }, [active]);

  useWrenFocusEffect(
    useCallback(() => {
      void revision;
      focused.current = true;
      if (!active) {
        cancel(false);
        return () => {
          focused.current = false;
          cancel(false);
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
      ? state.phase === "idle"
        ? {
            phase: "loading" as const,
            requestedAssetIds:
              batchedAssetPortfolioRequestedAssetIds(portfolios),
          }
        : state
      : ({ phase: "idle" } as const);
  return Object.freeze({ ...visible, refresh });
}
