import type { SQLiteDatabase } from "expo-sqlite";
import { useCallback, useRef, useState } from "react";
import { AppState } from "react-native";

import {
  readCachedAssetPortfolioPrices,
  saveAssetPriceObservations,
} from "../adapters/sqlite/assetPriceObservations";

import {
  assetPortfolioPriceRefreshDelay,
  batchedAssetPortfolioPriceIdentity,
  batchedAssetPortfolioPendingAssetIds,
  batchedAssetPortfolioRequestedAssetIds,
  BatchedAssetPortfolioPricesError,
  readBatchedAssetPortfolioPrices,
  retainEligiblePriceChains,
  retainPendingPriceQuotes,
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

  const cancel = useCallback(() => {
    generation.current += 1;
    clearTimer();
    controller.current?.abort();
    controller.current = undefined;
    // Inactive consumers do not own a refresh, but the ProductStack cache
    // retains the exact public quote identity for another focused consumer.
  }, [clearTimer]);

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
    if (nextController.signal.aborted) return;
    if (retained) {
      retained = {
        ...retained,
        snapshot: {
          ...retained.snapshot,
          chains: retainEligiblePriceChains(retained.snapshot.chains),
        },
      };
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
        const chains = retainPendingPriceQuotes(
          snapshot.chains,
          retained?.snapshot.chains,
        );
        presentation.publishSelectedPrices(requestIdentity, {
          phase: "loading",
          requestedAssetIds: batchedAssetPortfolioPendingAssetIds(snapshot),
          snapshot: { ...snapshot, chains },
          cached: retained?.cached === true && chains !== snapshot.chains,
          refreshFailed: false,
        });
      }
    };
    let refreshDelay = assetPortfolioPriceRefreshDelay();
    try {
      const snapshot = await readBatchedAssetPortfolioPrices(selected, {
        signal: nextController.signal,
        onProgress: publishProgress,
      });
      refreshDelay = assetPortfolioPriceRefreshDelay(snapshot);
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
            snapshot: {
              ...snapshot,
              chains: retainEligiblePriceChains(snapshot.chains),
            },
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
          snapshot: {
            ...current.snapshot,
            chains: retainEligiblePriceChains(current.snapshot.chains),
          },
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
            refreshDelay,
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
        cancel();
        return () => {
          focused.current = false;
          cancel();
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
          onInactive: cancel,
        },
      );
      lifecycle.sample();
      return () => {
        focused.current = false;
        lifecycle.remove();
        cancel();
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
