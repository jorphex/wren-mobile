import {
  createContext,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useMemo,
  useSyncExternalStore,
} from "react";

import type { AssetPortfolioSnapshot } from "./assetPortfolio";
import type { BatchedAssetPortfolioPriceSnapshot } from "./assetPortfolioPriceBatches";
import { subscribeToAssetPortfolioRegistry } from "./assetPortfolioRegistryEvents";
import { subscribeToAccountRegistry } from "./accountRegistry";
import { subscribeToChainRegistry } from "./chainRegistry";
import type { EnabledAssetPortfoliosSnapshot } from "./enabledAssetPortfolios";

export type AssetPortfolioPresentationState =
  | Readonly<{ phase: "loading"; portfolio?: never; message?: never }>
  | Readonly<{
      phase: "ready";
      portfolio: AssetPortfolioSnapshot;
      cached: boolean;
      refreshFailed?: boolean;
      refreshing: boolean;
      message?: never;
    }>
  | Readonly<{ phase: "error"; portfolio?: never; message: string }>;

export type EnabledAssetPortfoliosPresentationState =
  | Readonly<{
      phase: "loading";
      portfolio?: EnabledAssetPortfoliosSnapshot;
      message?: never;
    }>
  | Readonly<{
      phase: "ready";
      portfolio: EnabledAssetPortfoliosSnapshot;
      stale: boolean;
      message?: never;
    }>
  | Readonly<{
      phase: "error";
      portfolio?: EnabledAssetPortfoliosSnapshot;
      message: string;
    }>;

export type AssetPortfolioPricesPresentationState =
  | Readonly<{ phase: "idle" }>
  | Readonly<{
      phase: "loading";
      requestedAssetIds: readonly string[];
      snapshot?: BatchedAssetPortfolioPriceSnapshot;
      cached?: boolean;
      refreshFailed?: boolean;
    }>
  | Readonly<{ phase: "error"; requestedAssetIds: readonly string[] }>
  | Readonly<{
      phase: "ready";
      snapshot: BatchedAssetPortfolioPriceSnapshot;
      cached: boolean;
      refreshFailed?: boolean;
    }>;

export type EnabledAssetPortfolioPricesPresentationState =
  | Readonly<{ phase: "idle" }>
  | Readonly<{
      phase: "loading";
      requestedAssetIds: readonly string[];
      chains?: BatchedAssetPortfolioPriceSnapshot["chains"];
      stale?: boolean;
    }>
  | Readonly<{ phase: "error"; requestedAssetIds: readonly string[] }>
  | Readonly<{
      phase: "ready";
      chains: BatchedAssetPortfolioPriceSnapshot["chains"];
      stale?: boolean;
    }>;

interface Snapshot {
  readonly selected?: AssetPortfolioPresentationState;
  readonly enabled?: EnabledAssetPortfoliosPresentationState;
  readonly selectedPrices: ReadonlyMap<
    string,
    AssetPortfolioPricesPresentationState
  >;
  readonly enabledPrices: ReadonlyMap<
    string,
    EnabledAssetPortfolioPricesPresentationState
  >;
}

const MAX_PRICE_PRESENTATIONS_PER_SCOPE = 32;

function boundedPricePresentations<State>(
  current: ReadonlyMap<string, State>,
  identity: string,
  state: State,
): ReadonlyMap<string, State> {
  const next = new Map(current);
  next.delete(identity);
  next.set(identity, state);
  while (next.size > MAX_PRICE_PRESENTATIONS_PER_SCOPE) {
    const oldest = next.keys().next().value;
    if (oldest === undefined) break;
    next.delete(oldest);
  }
  return next;
}

export interface AssetPortfolioPresentationStore {
  subscribe(listener: () => void): () => void;
  getSnapshot(): Snapshot;
  publishSelected(state: AssetPortfolioPresentationState): void;
  publishEnabled(state: EnabledAssetPortfoliosPresentationState): void;
  publishSelectedPrices(
    identity: string,
    state: AssetPortfolioPricesPresentationState,
  ): void;
  publishEnabledPrices(
    identity: string,
    state: EnabledAssetPortfolioPricesPresentationState,
  ): void;
  /** Registry changes synchronously withdraw account- and RPC-bound balances. */
  withdrawBalanceEvidence(): void;
}

export function createAssetPortfolioPresentationStore(): AssetPortfolioPresentationStore {
  const listeners = new Set<() => void>();
  let snapshot: Snapshot = {
    selectedPrices: new Map(),
    enabledPrices: new Map(),
  };
  const publish = (next: Snapshot) => {
    snapshot = next;
    for (const listener of listeners) listener();
  };
  return Object.freeze({
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSnapshot: () => snapshot,
    publishSelected(selected: AssetPortfolioPresentationState) {
      publish({ ...snapshot, selected });
    },
    publishEnabled(enabled: EnabledAssetPortfoliosPresentationState) {
      publish({ ...snapshot, enabled });
    },
    publishSelectedPrices(
      identity: string,
      state: AssetPortfolioPricesPresentationState,
    ) {
      const selectedPrices = boundedPricePresentations(
        snapshot.selectedPrices,
        identity,
        state,
      );
      publish({ ...snapshot, selectedPrices });
    },
    publishEnabledPrices(
      identity: string,
      state: EnabledAssetPortfolioPricesPresentationState,
    ) {
      const enabledPrices = boundedPricePresentations(
        snapshot.enabledPrices,
        identity,
        state,
      );
      publish({ ...snapshot, enabledPrices });
    },
    withdrawBalanceEvidence() {
      // Do not retain an address, endpoint, or custom-token-derived balance across
      // a registry mutation. Price evidence is account-free and remains keyed by
      // its exact public identity, so it cannot become balance or signing authority.
      publish({
        selectedPrices: snapshot.selectedPrices,
        enabledPrices: snapshot.enabledPrices,
      });
    },
  });
}

const AssetPortfolioPresentationContext = createContext<
  AssetPortfolioPresentationStore | undefined
>(undefined);

/** ProductStack-lifetime presentation cache; persistence remains SQLite-owned. */
export function AssetPortfolioPresentationProvider({
  children,
}: Readonly<{ children: ReactNode }>) {
  const store = useMemo(() => createAssetPortfolioPresentationStore(), []);
  useLayoutEffect(() => {
    const withdraw = () => store.withdrawBalanceEvidence();
    const unsubscribeAccounts = subscribeToAccountRegistry(withdraw);
    const unsubscribeChains = subscribeToChainRegistry(withdraw);
    const unsubscribeTokens = subscribeToAssetPortfolioRegistry(withdraw);
    return () => {
      unsubscribeAccounts();
      unsubscribeChains();
      unsubscribeTokens();
    };
  }, [store]);
  return (
    <AssetPortfolioPresentationContext.Provider value={store}>
      {children}
    </AssetPortfolioPresentationContext.Provider>
  );
}

export function useAssetPortfolioPresentationStore(): AssetPortfolioPresentationStore {
  const store = useContext(AssetPortfolioPresentationContext);
  if (!store) {
    throw new Error("AssetPortfolioPresentationProvider is required");
  }
  return store;
}

/** Subscribe without a module singleton; each ProductStack owns its cache lifetime. */
export function useAssetPortfolioPresentationSnapshot(): Snapshot {
  const store = useAssetPortfolioPresentationStore();
  return useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot,
  );
}
