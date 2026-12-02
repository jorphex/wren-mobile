import type { SQLiteDatabase } from "expo-sqlite";
import { useCallback, useMemo } from "react";

import {
  useAssetPortfolioPresentationSnapshot,
  useAssetPortfolioPresentationStore,
} from "./assetPortfolioPresentation";
import type { EnabledChainAssetPortfolio } from "./enabledAssetPortfolios";
import {
  assetPortfolioPriceRefreshDelay,
  batchedAssetPortfolioPendingAssetIds,
  BatchedAssetPortfolioPricesError,
  describeAssetPortfolioPriceRequest,
  reconcileRetainedPriceQuotes,
  refreshBatchedAssetPortfolioPrices,
  retainEligiblePriceChains,
  retainUnresolvedPriceQuotes,
} from "./assetPortfolioPriceBatches";
import {
  useAssetPortfolioPriceRefresh,
  type LoadAssetPortfolioPrices,
} from "./useAssetPortfolioPriceRefresh";

/** Owns all quote requests under one focused, foreground-only lifecycle. */
export function useEnabledAssetPortfolioPrices(
  database: SQLiteDatabase,
  portfolios: readonly EnabledChainAssetPortfolio[] | undefined,
  active = true,
) {
  const request = useMemo(
    () =>
      active && portfolios
        ? describeAssetPortfolioPriceRequest(portfolios)
        : undefined,
    [active, portfolios],
  );
  const presentation = useAssetPortfolioPresentationStore();
  const shared = useAssetPortfolioPresentationSnapshot();
  const state = request && shared.enabledPrices.get(request.identity);
  const load = useCallback<LoadAssetPortfolioPrices>(
    async (refresh) => {
      const { signal, ownsRefresh, setRefreshDelay } = refresh;
      if (!portfolios || !request) return;
      const { identity: requestIdentity, requestedAssetIds } = request;
      const current = presentation
        .getSnapshot()
        .enabledPrices.get(requestIdentity);
      const retained =
        current &&
        (current.phase === "ready" || current.phase === "loading") &&
        current.chains
          ? retainEligiblePriceChains(current.chains)
          : undefined;
      presentation.publishEnabledPrices(requestIdentity, {
        phase: "loading",
        requestedAssetIds,
        ...(retained ? { chains: retained } : {}),
      });
      try {
        const snapshot = await refreshBatchedAssetPortfolioPrices(
          database,
          portfolios,
          {
            signal,
            canPersist: ownsRefresh,
            onProgress: (progress) => {
              if (ownsRefresh()) {
                presentation.publishEnabledPrices(requestIdentity, {
                  phase: "loading",
                  requestedAssetIds:
                    batchedAssetPortfolioPendingAssetIds(progress),
                  chains: retainUnresolvedPriceQuotes(
                    progress.chains,
                    retained,
                  ),
                });
              }
            },
          },
        );
        setRefreshDelay(assetPortfolioPriceRefreshDelay(snapshot));
        if (!ownsRefresh()) return;
        const { chains, retainedPrices } = await reconcileRetainedPriceQuotes(
          database,
          snapshot.chains,
          retained,
        );
        if (!ownsRefresh()) return;
        presentation.publishEnabledPrices(requestIdentity, {
          phase: "ready",
          chains,
          stale: retainedPrices,
        });
      } catch (error) {
        if (
          !ownsRefresh() ||
          (error instanceof BatchedAssetPortfolioPricesError &&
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
            chains: retainEligiblePriceChains(current.chains),
            stale: true,
          });
        } else {
          presentation.publishEnabledPrices(requestIdentity, {
            phase: "error",
            requestedAssetIds,
          });
        }
      }
    },
    [database, portfolios, presentation, request],
  );
  const { allowed, refresh } = useAssetPortfolioPriceRefresh(
    request !== undefined,
    load,
  );

  const visible =
    allowed && request
      ? (state ?? {
          phase: "loading" as const,
          requestedAssetIds: request.requestedAssetIds,
        })
      : ({ phase: "idle" } as const);
  return Object.freeze({ ...visible, refresh });
}
