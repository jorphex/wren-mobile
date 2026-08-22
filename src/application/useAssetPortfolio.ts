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
  ASSET_PORTFOLIO_MAX_REQUESTED_ASSET_IDS,
  AssetPortfolioError,
  assetPortfolioTokenDefinition,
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
      refreshing: boolean;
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
  const [requestedAssetIds, setRequestedAssetIds] = useState<readonly string[]>(
    Object.freeze([]),
  );
  const generation = useRef(0);
  const controller = useRef<AbortController | undefined>(undefined);
  const focused = useRef(false);

  const cancel = useCallback((withdraw: boolean) => {
    generation.current += 1;
    controller.current?.abort();
    controller.current = undefined;
    if (withdraw) setState({ phase: "loading" });
    else {
      setState((current) =>
        current.phase === "ready" && current.refreshing
          ? { ...current, refreshing: false }
          : current,
      );
    }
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
        setState((current) =>
          current.phase === "ready" &&
          samePortfolioAuthority(current.portfolio, cached)
            ? { ...current, refreshing: true }
            : {
                phase: "ready",
                portfolio: cached,
                cached: true,
                refreshing: true,
              },
        );
      }
    } catch {
      // Corrupt or mismatched presentation cache is ignored, never authoritative.
    }
    if (!cachedPublished) {
      setState((current) =>
        current.phase === "ready"
          ? { ...current, refreshing: true }
          : { phase: "loading" },
      );
    }
    try {
      const portfolio = await readAssetPortfolio(database, {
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
          setState((current) => ({
            phase: "ready",
            portfolio:
              current.phase === "ready" &&
              samePortfolioAuthority(current.portfolio, portfolio)
                ? mergeAssetPortfolioPages(current.portfolio, portfolio)
                : portfolio,
            cached: false,
            refreshing: false,
          }));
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
      } else {
        // Cached evidence remains usable after a foreground refresh fails, but
        // it must not leave the surface permanently announcing a refresh.
        setState((current) =>
          current.phase === "ready" && current.refreshing
            ? { ...current, refreshing: false }
            : current,
        );
      }
    } finally {
      if (requestGeneration === generation.current) {
        controller.current = undefined;
      }
    }
  }, [active, database, requestedAssetIds]);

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

/** Same-authority paging may enrich rows but never blanks a prior ready value. */
function mergeAssetPortfolioPages(
  previous: AssetPortfolioSnapshot,
  next: AssetPortfolioSnapshot,
): AssetPortfolioSnapshot {
  const nextTokens = new Map(
    next.tokens.map((token) => [
      assetPortfolioTokenDefinition(token).assetId,
      token,
    ]),
  );
  const tokens = previous.tokens.map((previousToken) => {
    const assetId = assetPortfolioTokenDefinition(previousToken).assetId;
    const nextToken = nextTokens.get(assetId);
    if (!nextToken || nextToken.balance.phase !== "ready") return previousToken;
    return nextToken;
  });
  for (const nextToken of next.tokens) {
    const assetId = assetPortfolioTokenDefinition(nextToken).assetId;
    if (
      !tokens.some(
        (token) => assetPortfolioTokenDefinition(token).assetId === assetId,
      )
    ) {
      tokens.push(nextToken);
    }
  }
  return Object.freeze({
    ...next,
    nativeBalance:
      next.nativeBalance.phase === "ready"
        ? next.nativeBalance
        : previous.nativeBalance,
    tokens: Object.freeze(tokens),
  });
}
