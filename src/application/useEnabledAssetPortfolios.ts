import { useFocusEffect } from "expo-router";
import type { SQLiteDatabase } from "expo-sqlite";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";

import { installAssetPortfolioLifecycle } from "./assetPortfolioLifecycle";
import { subscribeToChainRegistry } from "./chainRegistry";
import { subscribeToAccountRegistry } from "./accountRegistry";
import {
  ASSET_PORTFOLIO_MAX_REQUESTED_ASSET_IDS,
  assetPortfolioTokenDefinition,
} from "./assetPortfolio";
import {
  EnabledAssetPortfoliosError,
  readEnabledAssetPortfolios,
  type EnabledAssetPortfoliosSnapshot,
} from "./enabledAssetPortfolios";

export type EnabledAssetPortfoliosViewState =
  | Readonly<{
      phase: "loading";
      /** Last good rows are retained only for the same registry authority epoch. */
      portfolio?: EnabledAssetPortfoliosSnapshot;
      message?: never;
    }>
  | Readonly<{
      phase: "ready";
      portfolio: EnabledAssetPortfoliosSnapshot;
      message?: never;
    }>
  | Readonly<{
      phase: "error";
      /** A refresh failure never erases same-authority aggregate evidence. */
      portfolio?: EnabledAssetPortfoliosSnapshot;
      message: string;
    }>;

export const ENABLED_ASSET_PORTFOLIOS_HOOK_DEADLINE_MS = 35_000;

type EpochBoundEnabledAssetPortfoliosViewState =
  EnabledAssetPortfoliosViewState & Readonly<{ authorityEpoch?: number }>;

/** Owns one all-enabled read only while its route scope is focused and active. */
export function useEnabledAssetPortfolios(
  database: SQLiteDatabase,
  active = true,
) {
  const [state, setState] = useState<EpochBoundEnabledAssetPortfoliosViewState>(
    {
      phase: "loading",
    },
  );
  const [revision, setRevision] = useState(0);
  const [requestedAssetIds, setRequestedAssetIds] = useState<readonly string[]>(
    Object.freeze([]),
  );
  const generation = useRef(0);
  const controller = useRef<AbortController | undefined>(undefined);
  const focused = useRef(false);
  const authorityEpoch = useRef(0);

  const cancel = useCallback((withdraw: boolean) => {
    generation.current += 1;
    controller.current?.abort();
    controller.current = undefined;
    if (withdraw) setState({ phase: "loading" });
  }, []);

  const load = useCallback(async () => {
    const requestAuthorityEpoch = authorityEpoch.current;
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
    setState((current) =>
      current.authorityEpoch === requestAuthorityEpoch && current.portfolio
        ? {
            phase: "loading",
            portfolio: current.portfolio,
            authorityEpoch: requestAuthorityEpoch,
          }
        : { phase: "loading", authorityEpoch: requestAuthorityEpoch },
    );
    const deadline = setTimeout(() => {
      if (requestGeneration !== generation.current) return;
      generation.current += 1;
      nextController.abort();
      controller.current = undefined;
      setState((current) =>
        current.authorityEpoch === requestAuthorityEpoch && current.portfolio
          ? {
              phase: "error",
              portfolio: current.portfolio,
              authorityEpoch: requestAuthorityEpoch,
              message: "Asset refresh timed out. Showing last known assets.",
            }
          : {
              phase: "error",
              authorityEpoch: requestAuthorityEpoch,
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
        setState((current) => ({
          phase: "ready",
          portfolio:
            current.authorityEpoch === requestAuthorityEpoch &&
            current.portfolio &&
            sameEnabledPortfolioAuthority(current.portfolio, portfolio)
              ? mergeEnabledPortfolioPages(current.portfolio, portfolio)
              : portfolio,
          authorityEpoch: requestAuthorityEpoch,
        }));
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
      setState((current) => ({
        phase: "error",
        ...(current.authorityEpoch === requestAuthorityEpoch &&
        current.portfolio
          ? { portfolio: current.portfolio }
          : {}),
        authorityEpoch: requestAuthorityEpoch,
        message:
          error instanceof EnabledAssetPortfoliosError &&
          error.code === "authority-changed"
            ? "Accounts or networks changed. Refresh assets."
            : error instanceof EnabledAssetPortfoliosError &&
                error.code === "capacity-exceeded"
              ? "Disable some networks to load all assets."
              : "Assets could not be loaded.",
      }));
    } finally {
      clearTimeout(deadline);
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
    // Unlike normal backgrounding, a registry notification invalidates the producing authority.
    // The subscription deliberately outlives route focus so stale aggregate rows cannot revive.
    authorityEpoch.current += 1;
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
          // Same-authority aggregate rows remain useful on return; registry notifications below
          // still withdraw them synchronously if their producing authority changes.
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

  const visible: EnabledAssetPortfoliosViewState = active
    ? (() => {
        const { authorityEpoch: _authorityEpoch, ...presentation } = state;
        return presentation;
      })()
    : { phase: "loading" };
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

/** Same authority pages may enrich balances, but cannot erase ready rows. */
function mergeEnabledPortfolioPages(
  previous: EnabledAssetPortfoliosSnapshot,
  next: EnabledAssetPortfoliosSnapshot,
): EnabledAssetPortfoliosSnapshot {
  const previousByChain = new Map(
    previous.chains.map((chain) => [chain.chain.id, chain]),
  );
  return Object.freeze({
    ...next,
    chains: Object.freeze(
      next.chains.map((nextChain) => {
        const previousChain = previousByChain.get(nextChain.chain.id);
        if (!previousChain) return nextChain;
        const nextTokens = new Map(
          nextChain.tokens.map((token) => [
            assetPortfolioTokenDefinition(token).assetId,
            token,
          ]),
        );
        const tokens = previousChain.tokens.map((previousToken) => {
          const nextToken = nextTokens.get(
            assetPortfolioTokenDefinition(previousToken).assetId,
          );
          return !nextToken || nextToken.balance.phase !== "ready"
            ? previousToken
            : nextToken;
        });
        const present = new Set(
          tokens.map((token) => assetPortfolioTokenDefinition(token).assetId),
        );
        for (const nextToken of nextChain.tokens) {
          const assetId = assetPortfolioTokenDefinition(nextToken).assetId;
          if (!present.has(assetId)) tokens.push(nextToken);
        }
        return Object.freeze({
          ...nextChain,
          nativeBalance:
            nextChain.nativeBalance.phase === "ready"
              ? nextChain.nativeBalance
              : previousChain.nativeBalance,
          tokens: Object.freeze(tokens),
        });
      }),
    ),
  });
}
