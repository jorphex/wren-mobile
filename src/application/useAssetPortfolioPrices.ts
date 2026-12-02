import type { SQLiteDatabase } from "expo-sqlite";
import { useCallback, useMemo } from "react";

import { readCachedAssetPortfolioPrices } from "../adapters/sqlite/assetPriceObservations";

import {
  assetPortfolioPriceRefreshDelay,
  batchedAssetPortfolioPendingAssetIds,
  BatchedAssetPortfolioPricesError,
  describeAssetPortfolioPriceRequest,
  mergeCachedAssetPortfolioPriceSnapshot,
  reconcileRetainedPriceQuotes,
  refreshBatchedAssetPortfolioPrices,
  retainEligiblePriceChains,
  retainUnresolvedPriceQuotes,
  type BatchedAssetPortfolioPriceSnapshot,
} from "./assetPortfolioPriceBatches";
import type { AssetPortfolioSnapshot } from "./assetPortfolio";
import {
  useAssetPortfolioPresentationSnapshot,
  useAssetPortfolioPresentationStore,
} from "./assetPortfolioPresentation";
import {
  useAssetPortfolioPriceRefresh,
  type LoadAssetPortfolioPrices,
} from "./useAssetPortfolioPriceRefresh";

/**
 * Owns one focused, foreground-only portfolio quote. The call is account-free:
 * only public identifiers for assets with proven nonzero balances leave Wren.
 */
export function useAssetPortfolioPrices(
  database: SQLiteDatabase,
  portfolio: AssetPortfolioSnapshot | undefined,
  active = true,
) {
  const request = useMemo(
    () =>
      active && portfolio
        ? describeAssetPortfolioPriceRequest([portfolio])
        : undefined,
    [active, portfolio],
  );
  const presentation = useAssetPortfolioPresentationStore();
  const shared = useAssetPortfolioPresentationSnapshot();
  const state = request && shared.selectedPrices.get(request.identity);
  const load = useCallback<LoadAssetPortfolioPrices>(
    async (refresh) => {
      const { signal, ownsRefresh, setRefreshDelay } = refresh;
      if (!portfolio || !request) return;
      const { identity: requestIdentity, requestedAssetIds } = request;
      const current = presentation
        .getSnapshot()
        .selectedPrices.get(requestIdentity);
      const previous =
        current?.phase === "ready" || current?.phase === "loading"
          ? current
          : undefined;
      let retained = previous?.snapshot
        ? {
            snapshot: {
              ...previous.snapshot,
              chains: retainEligiblePriceChains(previous.snapshot.chains),
            },
            cached: previous.cached === true,
          }
        : undefined;
      let progress: BatchedAssetPortfolioPriceSnapshot | undefined;
      let checkedCommittedPrices = false;
      const publishLoading = () => {
        if (!ownsRefresh()) return;
        const snapshot = progress ?? retained?.snapshot;
        // Validate live pool quotes before filling gaps from the previous view.
        const currentChains =
          progress &&
          retainEligiblePriceChains(progress.chains, !checkedCommittedPrices);
        const chains = currentChains
          ? retainUnresolvedPriceQuotes(
              currentChains,
              retained?.snapshot.chains,
            )
          : snapshot && retainEligiblePriceChains(snapshot.chains);
        const visible = snapshot && chains && { ...snapshot, chains };
        presentation.publishSelectedPrices(requestIdentity, {
          phase: "loading",
          requestedAssetIds:
            progress && visible
              ? batchedAssetPortfolioPendingAssetIds(visible)
              : requestedAssetIds,
          ...(visible
            ? {
                snapshot: visible,
                cached:
                  retained?.cached === true &&
                  (!currentChains || chains !== currentChains),
              }
            : {}),
          refreshFailed: false,
        });
      };
      publishLoading();
      const applyCache = (
        cached: BatchedAssetPortfolioPriceSnapshot | undefined,
      ) => {
        if (!ownsRefresh()) return;
        const firstRead = !checkedCommittedPrices;
        checkedCommittedPrices = true;
        const previous = retained?.snapshot;
        const snapshot = cached
          ? mergeCachedAssetPortfolioPriceSnapshot(cached, previous)
          : previous;
        if (snapshot && snapshot !== previous) {
          retained = { snapshot, cached: true };
          publishLoading();
        } else if (firstRead && (progress || snapshot)) {
          publishLoading();
        }
      };
      // Cache recovery may wait on a prior write while providers can already quote.
      const hydrateCache = readCachedAssetPortfolioPrices(
        database,
        portfolio.chain.id,
        requestedAssetIds,
        applyCache,
      ).then(applyCache, () => applyCache(undefined));
      try {
        const snapshot = await refreshBatchedAssetPortfolioPrices(
          database,
          [portfolio],
          {
            signal,
            onProgress: (snapshot) => {
              progress = snapshot;
              publishLoading();
            },
            canPersist: ownsRefresh,
          },
        );
        setRefreshDelay(assetPortfolioPriceRefreshDelay(snapshot));
        if (!ownsRefresh()) return;
        await hydrateCache;
        if (!ownsRefresh()) return;
        const { chains, retainedPrices } = await reconcileRetainedPriceQuotes(
          database,
          snapshot.chains,
          retained?.snapshot.chains,
        );
        if (!ownsRefresh()) return;
        presentation.publishSelectedPrices(requestIdentity, {
          phase: "ready",
          snapshot: {
            ...snapshot,
            chains,
          },
          cached: retainedPrices,
          refreshFailed: retainedPrices,
        });
      } catch (error) {
        if (
          !ownsRefresh() ||
          (error instanceof BatchedAssetPortfolioPricesError &&
            error.code === "cancelled")
        ) {
          return;
        }
        await hydrateCache;
        if (!ownsRefresh()) return;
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
      }
    },
    [database, portfolio, presentation, request],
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
      : { phase: "idle" as const };
  return Object.freeze({ ...visible, refresh });
}
