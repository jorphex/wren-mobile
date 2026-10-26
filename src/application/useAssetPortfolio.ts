import type { SQLiteDatabase } from "expo-sqlite";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { AppState } from "react-native";

import {
  readCachedAssetPortfolio,
  saveAssetBalanceObservations,
} from "../adapters/sqlite/assetBalanceObservations";
import { installAssetPortfolioLifecycle } from "./assetPortfolioLifecycle";
import { subscribeToAssetPortfolioRegistry } from "./assetPortfolioRegistryEvents";
import {
  type AssetPortfolioPresentationState,
  createAssetPortfolioPresentationStore,
  useAssetPortfolioPresentationStore,
} from "./assetPortfolioPresentation";
import { subscribeToChainRegistry } from "./chainRegistry";
import { subscribeToAccountRegistry } from "./accountRegistry";
import {
  ASSET_PORTFOLIO_MAX_REQUESTED_ASSET_IDS,
  AssetPortfolioError,
  assetPortfolioTokenDefinition,
  readAssetPortfolio,
  readAssetPortfolioAuthority,
  type AssetPortfolioSnapshot,
} from "./assetPortfolio";
import { mergeAssetPortfolioPages } from "./assetPortfolioPageMerge";
import { selectedPortfolioNeedsRefresh } from "./assetPortfolioRefreshPolicy";
import { useWrenFocusEffect } from "../components/useWrenFocusEffect";
import type { Eip155ChainId } from "../domain/chain";

export {
  assetPortfolioCachedEvidenceKind,
  type AssetPortfolioCachedEvidenceKind,
} from "./assetPortfolioCachedEvidence";

export type AssetPortfolioViewState = AssetPortfolioPresentationState;

/**
 * Owns one focused/foreground refresh generation. Backgrounding aborts work
 * while retaining exact presentation evidence; authority changes withdraw it.
 */
export function useAssetPortfolio(
  database: SQLiteDatabase,
  active = true,
  chainId?: Eip155ChainId,
) {
  const selectedPresentation = useAssetPortfolioPresentationStore();
  // A route-scoped read must never replace Wallet's selected-chain evidence.
  const routePresentation = useMemo(
    () => (chainId ? createAssetPortfolioPresentationStore() : undefined),
    [chainId],
  );
  const presentation = routePresentation ?? selectedPresentation;
  const shared = useSyncExternalStore(
    presentation.subscribe,
    presentation.getSnapshot,
    presentation.getSnapshot,
  );
  const state = shared.selected ?? ({ phase: "loading" } as const);
  const [revision, setRevision] = useState(0);
  const [requestedAssetIds, setRequestedAssetIds] = useState<readonly string[]>(
    Object.freeze([]),
  );
  const generation = useRef(0);
  const controller = useRef<AbortController | undefined>(undefined);
  const focused = useRef(false);
  const handledRevision = useRef(0);

  const cancel = useCallback(
    (withdraw: boolean) => {
      generation.current += 1;
      controller.current?.abort();
      controller.current = undefined;
      if (withdraw) presentation.publishSelected({ phase: "loading" });
      else {
        const current = presentation.getSnapshot().selected ?? {
          phase: "loading",
        };
        presentation.publishSelected(
          current.phase === "ready" && current.refreshing
            ? { ...current, refreshing: false }
            : current,
        );
      }
    },
    [presentation],
  );

  const load = useCallback(
    async (force = false) => {
      const presented = presentation.getSnapshot().selected;
      if (
        presented?.phase === "ready" &&
        !selectedPortfolioNeedsRefresh(
          presented.portfolio,
          requestedAssetIds,
          force,
        )
      ) {
        return;
      }
      const requestGeneration = ++generation.current;
      controller.current?.abort();
      const nextController = new AbortController();
      controller.current = nextController;
      if (!active || !focused.current || AppState.currentState !== "active") {
        nextController.abort();
        controller.current = undefined;
        return;
      }
      let cachedPublished = false;
      try {
        const authority = await readAssetPortfolioAuthority(database, chainId);
        const cached = await readCachedAssetPortfolio(database, authority);
        if (
          cached &&
          requestGeneration === generation.current &&
          active &&
          focused.current &&
          AppState.currentState === "active"
        ) {
          cachedPublished = true;
          const current = presentation.getSnapshot().selected ?? {
            phase: "loading",
          };
          presentation.publishSelected(
            current.phase === "ready" &&
              samePortfolioAuthority(current.portfolio, cached)
              ? { ...current, refreshFailed: false, refreshing: force }
              : {
                  phase: "ready",
                  portfolio: cached,
                  cached: true,
                  refreshFailed: false,
                  refreshing: force,
                },
          );
        }
      } catch {
        // Corrupt or mismatched presentation cache is ignored, never authoritative.
      }
      if (!cachedPublished) {
        const current = presentation.getSnapshot().selected ?? {
          phase: "loading",
        };
        presentation.publishSelected(
          current.phase === "ready"
            ? force
              ? { ...current, refreshFailed: false, refreshing: true }
              : { ...current, refreshFailed: false }
            : { phase: "loading" },
        );
      }
      try {
        const portfolio = await readAssetPortfolio(database, {
          ...(chainId ? { chainId, retainRequestedZeroBalances: true } : {}),
          signal: nextController.signal,
          requestedAssetIds,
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
            const current = presentation.getSnapshot().selected ?? {
              phase: "loading",
            };
            const merged =
              current.phase === "ready" &&
              samePortfolioAuthority(current.portfolio, portfolio)
                ? mergeAssetPortfolioPages(current.portfolio, portfolio)
                : Object.freeze({ portfolio, stale: false });
            presentation.publishSelected({
              phase: "ready",
              portfolio: merged.portfolio,
              cached: merged.stale,
              refreshFailed: false,
              refreshing: false,
            });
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
        const current = presentation.getSnapshot().selected;
        if (current?.phase === "ready") {
          // Same-authority in-memory evidence remains useful even when SQLite had no rows (for
          // example, a valid empty or unavailable portfolio). Mark it as last known after failure.
          presentation.publishSelected({
            ...current,
            cached: true,
            refreshFailed: true,
            refreshing: false,
          });
        } else {
          presentation.publishSelected({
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
    },
    [active, chainId, database, presentation, requestedAssetIds],
  );

  const refresh = useCallback(() => {
    if (active) setRevision((current) => current + 1);
  }, [active]);

  const requestVisibleAssetIds = useCallback((assetIds: readonly string[]) => {
    const next = normalizeRequestedAssetIds(assetIds);
    setRequestedAssetIds((current) =>
      next.length === current.length &&
      next.every((assetId, index) => assetId === current[index])
        ? current
        : next,
    );
  }, []);

  const invalidateAuthority = useCallback(() => {
    // This remains mounted while the route is blurred, so a changed account, chain, or endpoint
    // cannot reappear as an apparently current cached Home portfolio on the next focus.
    cancel(chainId !== undefined);
    if (focused.current && active && AppState.currentState === "active") {
      void load(true);
    }
  }, [active, cancel, chainId, load]);

  useEffect(() => {
    const unsubscribeAccount = subscribeToAccountRegistry(invalidateAuthority);
    const unsubscribeChain = subscribeToChainRegistry(invalidateAuthority);
    const unsubscribeTokens =
      subscribeToAssetPortfolioRegistry(invalidateAuthority);
    return () => {
      unsubscribeAccount();
      unsubscribeChain();
      unsubscribeTokens();
    };
  }, [invalidateAuthority]);

  useWrenFocusEffect(
    useCallback(() => {
      focused.current = true;
      let force = revision !== handledRevision.current;
      handledRevision.current = revision;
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
            if (focused.current) void load(force);
            force = false;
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
  return Object.freeze({ ...visible, refresh, requestVisibleAssetIds });
}

function normalizeRequestedAssetIds(
  assetIds: readonly string[],
): readonly string[] {
  const unique = new Set<string>();
  const result: string[] = [];
  for (const assetId of assetIds) {
    if (
      result.length >= ASSET_PORTFOLIO_MAX_REQUESTED_ASSET_IDS ||
      typeof assetId !== "string" ||
      assetId.length === 0 ||
      assetId.length > 256 ||
      unique.has(assetId)
    ) {
      continue;
    }
    unique.add(assetId);
    result.push(assetId);
  }
  return Object.freeze(result);
}

function samePortfolioAuthority(
  left: AssetPortfolioSnapshot,
  right: AssetPortfolioSnapshot,
): boolean {
  const tokenIdentity = (portfolio: AssetPortfolioSnapshot) =>
    portfolio.tokens.flatMap((token) => {
      const definition = assetPortfolioTokenDefinition(token);
      return token.record
        ? [definition.assetId, token.record.observation.evidenceFingerprint]
        : [];
    });
  return (
    left.account?.id === right.account?.id &&
    left.chain.id === right.chain.id &&
    JSON.stringify(left.chain.rpcEndpoints) ===
      JSON.stringify(right.chain.rpcEndpoints) &&
    JSON.stringify(tokenIdentity(left)) === JSON.stringify(tokenIdentity(right))
  );
}
