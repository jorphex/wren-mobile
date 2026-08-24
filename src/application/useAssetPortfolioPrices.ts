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
import {
  type AssetPortfolioPricesPresentationState,
  useAssetPortfolioPresentationSnapshot,
  useAssetPortfolioPresentationStore,
} from "./assetPortfolioPresentation";
import { useWrenFocusEffect } from "../components/useWrenFocusEffect";

export const ASSET_PORTFOLIO_PRICE_REFRESH_MS = 5 * 60 * 1_000;

export type AssetPortfolioPriceViewState =
  AssetPortfolioPricesPresentationState;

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
  const presentation = useAssetPortfolioPresentationStore();
  const shared = useAssetPortfolioPresentationSnapshot();
  const state = identity
    ? (shared.selectedPrices.get(identity) ?? ({ phase: "idle" } as const))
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
      // Inactive consumers do not own a refresh, but the ProductStack cache
      // retains the exact public quote identity for another focused consumer.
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
      return;
    }

    const nextController = new AbortController();
    controller.current = nextController;
    const sharedBeforeCache = presentation
      .getSnapshot()
      .selectedPrices.get(requestIdentity);
    let retained =
      sharedBeforeCache &&
      (sharedBeforeCache.phase === "ready" ||
        sharedBeforeCache.phase === "loading") &&
      sharedBeforeCache.snapshot
        ? {
            snapshot: sharedBeforeCache.snapshot,
            cached: sharedBeforeCache.cached ?? false,
          }
        : undefined;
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
        if (
          !retained ||
          cached.refreshedAtMs > retained.snapshot.refreshedAtMs
        ) {
          retained = { snapshot: cached, cached: true };
        }
      }
    } catch {
      // Corrupt or mismatched price cache is presentation-only and ignored.
    }
    presentation.publishSelectedPrices(requestIdentity, {
      phase: "loading",
      requestedAssetIds,
      ...(retained ?? {}),
      refreshFailed: false,
    });
    const publishProgress = (snapshot: BatchedAssetPortfolioPriceSnapshot) => {
      if (
        requestGeneration === generation.current &&
        active &&
        focused.current &&
        AppState.currentState === "active" &&
        !nextController.signal.aborted
      ) {
        presentation.publishSelectedPrices(requestIdentity, {
          phase: "loading",
          requestedAssetIds: batchedAssetPortfolioPendingAssetIds(snapshot),
          snapshot,
          cached: false,
          refreshFailed: false,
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
          presentation.publishSelectedPrices(requestIdentity, {
            phase: "ready",
            snapshot,
            cached: false,
            refreshFailed: false,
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
      const current = presentation
        .getSnapshot()
        .selectedPrices.get(requestIdentity);
      if (
        current &&
        (current.phase === "ready" || current.phase === "loading") &&
        current.snapshot
      ) {
        presentation.publishSelectedPrices(requestIdentity, {
          phase: "ready",
          snapshot: current.snapshot,
          cached: true,
          refreshFailed: true,
        });
      } else {
        presentation.publishSelectedPrices(requestIdentity, {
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
            ASSET_PORTFOLIO_PRICE_REFRESH_MS,
          );
        }
      }
    }
  }, [active, clearTimer, database, portfolio, presentation]);

  const refresh = useCallback(() => {
    if (active) setRevision((current) => current + 1);
  }, [active]);

  useWrenFocusEffect(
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
      ? state.phase === "idle"
        ? {
            phase: "loading" as const,
            requestedAssetIds:
              batchedAssetPortfolioRequestedAssetIds(portfolios),
          }
        : state
      : { phase: "idle" as const };
  return Object.freeze({ ...visible, refresh });
}
