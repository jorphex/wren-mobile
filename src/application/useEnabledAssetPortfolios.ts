import type { SQLiteDatabase } from "expo-sqlite";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";

import { saveAssetBalanceObservations } from "../adapters/sqlite/assetBalanceObservations";
import { installAssetPortfolioLifecycle } from "./assetPortfolioLifecycle";
import { subscribeToAssetPortfolioRegistry } from "./assetPortfolioRegistryEvents";
import {
  type EnabledAssetPortfoliosPresentationState,
  useAssetPortfolioPresentationSnapshot,
  useAssetPortfolioPresentationStore,
} from "./assetPortfolioPresentation";
import { subscribeToChainRegistry } from "./chainRegistry";
import { subscribeToAccountRegistry } from "./accountRegistry";
import {
  assetPortfolioTokenDefinition,
  normalizeRequestedAssetIds,
} from "./assetPortfolio";
import {
  EnabledAssetPortfoliosError,
  readCachedEnabledAssetPortfolios,
  readEnabledAssetPortfolios,
  type EnabledAssetPortfoliosSnapshot,
} from "./enabledAssetPortfolios";
import { mergeEnabledPortfolioPages } from "./assetPortfolioPageMerge";
import { enabledPortfolioNeedsRefresh } from "./assetPortfolioRefreshPolicy";
import { useWrenFocusEffect } from "../components/useWrenFocusEffect";

export type EnabledAssetPortfoliosViewState =
  EnabledAssetPortfoliosPresentationState;

export const ENABLED_ASSET_PORTFOLIOS_HOOK_DEADLINE_MS = 35_000;

/** Owns one all-enabled read only while its route scope is focused and active. */
export function useEnabledAssetPortfolios(
  database: SQLiteDatabase,
  active = true,
) {
  const presentation = useAssetPortfolioPresentationStore();
  const shared = useAssetPortfolioPresentationSnapshot();
  const state = shared.enabled ?? ({ phase: "loading" } as const);
  const [revision, setRevision] = useState(0);
  const [requestedAssetIds, setRequestedAssetIds] = useState<readonly string[]>(
    Object.freeze([]),
  );
  const generation = useRef(0);
  const controller = useRef<AbortController | undefined>(undefined);
  const focused = useRef(false);
  const authorityEpoch = useRef(0);
  const handledRevision = useRef(0);

  const cancel = useCallback(() => {
    generation.current += 1;
    controller.current?.abort();
    controller.current = undefined;
  }, []);

  const load = useCallback(
    async (force = false) => {
      const presented = presentation.getSnapshot().enabled;
      if (
        presented?.phase === "ready" &&
        !enabledPortfolioNeedsRefresh(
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
      let current = presentation.getSnapshot().enabled;
      if (!current?.portfolio) {
        try {
          const cached = await readCachedEnabledAssetPortfolios(database);
          if (
            cached &&
            requestGeneration === generation.current &&
            active &&
            focused.current &&
            AppState.currentState === "active"
          ) {
            presentation.publishEnabled({
              phase: "loading",
              portfolio: cached,
            });
            current = presentation.getSnapshot().enabled;
          }
        } catch {
          // Corrupt or mismatched presentation cache is ignored, never authoritative.
        }
      }
      if (force || !current?.portfolio) {
        presentation.publishEnabled(
          current?.portfolio
            ? {
                phase: "loading",
                portfolio: current.portfolio,
              }
            : { phase: "loading" },
        );
      }
      const deadline = setTimeout(() => {
        if (requestGeneration !== generation.current) return;
        generation.current += 1;
        nextController.abort();
        controller.current = undefined;
        const current = presentation.getSnapshot().enabled;
        presentation.publishEnabled(
          current?.portfolio
            ? {
                phase: "error",
                portfolio: current.portfolio,
                message: "Asset refresh timed out. Showing last known assets.",
              }
            : {
                phase: "error",
                message: "Assets could not be loaded.",
              },
        );
      }, ENABLED_ASSET_PORTFOLIOS_HOOK_DEADLINE_MS);
      try {
        const portfolio = await readEnabledAssetPortfolios(database, {
          signal: nextController.signal,
          requestedAssetIds,
        });
        if (
          requestGeneration === generation.current &&
          active &&
          focused.current &&
          AppState.currentState === "active"
        ) {
          const current = presentation.getSnapshot().enabled;
          const merged =
            current?.portfolio &&
            sameEnabledPortfolioAuthority(current.portfolio, portfolio)
              ? mergeEnabledPortfolioPages(current.portfolio, portfolio)
              : Object.freeze({ portfolio, stale: false });
          for (const chainPortfolio of merged.portfolio.chains) {
            try {
              await saveAssetBalanceObservations(database, {
                account: merged.portfolio.account,
                chain: chainPortfolio.chain,
                nativeBalance: chainPortfolio.nativeBalance,
                tokens: chainPortfolio.tokens,
                balanceCoverage: chainPortfolio.balanceCoverage,
                refreshedAtMs: merged.portfolio.refreshedAtMs,
              });
            } catch {
              // Fresh network evidence remains usable if presentation caching fails.
            }
          }
          if (
            requestGeneration === generation.current &&
            active &&
            focused.current &&
            AppState.currentState === "active"
          ) {
            presentation.publishEnabled({
              phase: "ready",
              portfolio: merged.portfolio,
              stale: merged.stale,
            });
          }
        }
      } catch (error) {
        if (
          requestGeneration !== generation.current ||
          !active ||
          !focused.current ||
          AppState.currentState !== "active" ||
          (error instanceof EnabledAssetPortfoliosError &&
            error.code === "cancelled")
        ) {
          return;
        }
        const current = presentation.getSnapshot().enabled;
        presentation.publishEnabled({
          phase: "error",
          ...(current?.portfolio ? { portfolio: current.portfolio } : {}),
          message:
            error instanceof EnabledAssetPortfoliosError &&
            error.code === "authority-changed"
              ? "Accounts or networks changed. Refresh assets."
              : error instanceof EnabledAssetPortfoliosError &&
                  error.code === "capacity-exceeded"
                ? "Disable some networks to load all assets."
                : "Assets could not be loaded.",
        });
      } finally {
        clearTimeout(deadline);
        if (requestGeneration === generation.current) {
          controller.current = undefined;
        }
      }
    },
    [active, database, presentation, requestedAssetIds],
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
    // Unlike normal backgrounding, a registry notification invalidates the producing authority.
    // The subscription deliberately outlives route focus so stale aggregate rows cannot revive.
    authorityEpoch.current += 1;
    cancel();
    if (focused.current && active && AppState.currentState === "active") {
      void load(true);
    }
  }, [active, cancel, load]);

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
            if (focused.current) void load(force);
            force = false;
          },
          // Same-authority aggregate rows remain useful on return; registry notifications below
          // still withdraw them synchronously if their producing authority changes.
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

  const visible: EnabledAssetPortfoliosViewState = active
    ? state
    : { phase: "loading" };
  return Object.freeze({ ...visible, refresh, requestVisibleAssetIds });
}

function sameEnabledPortfolioAuthority(
  left: EnabledAssetPortfoliosSnapshot,
  right: EnabledAssetPortfoliosSnapshot,
): boolean {
  const accountIdentity = (portfolio: EnabledAssetPortfoliosSnapshot) => {
    const account = portfolio.account;
    if (!account) return null;
    return account.type === "watch"
      ? [account.id, account.type, account.address]
      : [
          account.id,
          account.type,
          account.address,
          account.vaultId,
          account.derivationPath,
        ];
  };
  const chainIdentity = (portfolio: EnabledAssetPortfoliosSnapshot) =>
    portfolio.chains.map(({ chain, tokens }) => [
      chain.id,
      chain.rpcEndpoints,
      tokens.flatMap((token) => {
        if (!token.record) return [];
        return [
          [
            assetPortfolioTokenDefinition(token).assetId,
            token.record.observation.evidenceFingerprint,
          ],
        ];
      }),
    ]);
  return (
    left.selectedChainId === right.selectedChainId &&
    JSON.stringify(accountIdentity(left)) ===
      JSON.stringify(accountIdentity(right)) &&
    JSON.stringify(chainIdentity(left)) === JSON.stringify(chainIdentity(right))
  );
}
