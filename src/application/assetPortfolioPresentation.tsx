import {
  createContext,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useMemo,
  useSyncExternalStore,
} from "react";

import {
  comparePriceObservations,
  comparePriceObservationTimes,
} from "../domain/assetPortfolioPrice";
import type { AssetPortfolioSnapshot } from "./assetPortfolio";
import type {
  AssetPriceEvidence,
  BatchedAssetPortfolioPriceSnapshot,
  ObservedAssetPrice,
} from "./assetPortfolioPriceBatches";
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

type AssetPortfolioPricesPresentationState =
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

type EnabledAssetPortfolioPricesPresentationState =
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

type PricePresentationState =
  | AssetPortfolioPricesPresentationState
  | EnabledAssetPortfolioPricesPresentationState;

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
const MAX_PRICE_MISSES = 5_000;

function priceChains(state: PricePresentationState) {
  if ("snapshot" in state) return state.snapshot?.chains;
  if ("chains" in state) return state.chains;
  return undefined;
}

function applyPriceMisses<State extends PricePresentationState>(
  state: State,
  misses: ReadonlyMap<string, ObservedAssetPrice>,
): State {
  const chains = priceChains(state);
  if (!chains || misses.size === 0) return state;

  const apply = (quote: ObservedAssetPrice) => {
    if (quote.entry.phase !== "priced") return quote;
    const miss = misses.get(quote.assetId);
    return miss && comparePriceObservationTimes(miss, quote) > 0 ? miss : quote;
  };
  const updated = chains.map((chain) => {
    const nativeQuote = chain.nativeQuote && apply(chain.nativeQuote);
    const assets = chain.assets.map((asset) =>
      asset.phase === "observed" ? apply(asset) : asset,
    );
    if (
      nativeQuote === chain.nativeQuote &&
      assets.every((asset, index) => asset === chain.assets[index])
    ) {
      return chain;
    }
    return { ...chain, assets, ...(nativeQuote ? { nativeQuote } : {}) };
  });
  if (updated.every((chain, index) => chain === chains[index])) return state;
  if ("snapshot" in state && state.snapshot) {
    return { ...state, snapshot: { ...state.snapshot, chains: updated } };
  }
  return { ...state, chains: updated };
}

function mapPricePresentations<State extends PricePresentationState>(
  states: ReadonlyMap<string, State>,
  reconcile: (state: State) => State,
): ReadonlyMap<string, State> {
  let updated: Map<string, State> | undefined;
  for (const [identity, state] of states) {
    const next = reconcile(state);
    if (next !== state) {
      updated ??= new Map(states);
      updated.set(identity, next);
    }
  }
  return updated ?? states;
}

function primaryPrices(
  states: Iterable<PricePresentationState>,
): ReadonlyMap<string, ObservedAssetPrice> {
  const prices = new Map<string, ObservedAssetPrice>();
  const remember = (asset: AssetPriceEvidence) => {
    if (
      asset.phase !== "observed" ||
      asset.entry.phase !== "priced" ||
      asset.entry.source === "geckoterminal"
    )
      return;
    const previous = prices.get(asset.assetId);
    if (!previous || comparePriceObservations(asset, previous) > 0) {
      prices.set(asset.assetId, asset);
    }
  };
  for (const state of states) {
    for (const { assets, nativeQuote } of priceChains(state) ?? []) {
      if (nativeQuote) remember(nativeQuote);
      for (const asset of assets) remember(asset);
    }
  }
  return prices;
}

function shouldUseSharedPrice(
  quote: ObservedAssetPrice,
  current: AssetPriceEvidence | undefined,
): boolean {
  return (
    current?.phase !== "observed" ||
    (current.entry.phase !== "unavailable" &&
      comparePriceObservations(quote, current) > 0)
  );
}

function applySharedPrices<State extends PricePresentationState>(
  state: State,
  prices: ReadonlyMap<string, ObservedAssetPrice>,
  incoming?: { otherPrices: ReadonlyMap<string, ObservedAssetPrice> },
): State {
  const current = priceChains(state);
  const otherPrices = incoming?.otherPrices;
  if (!current || (!prices.size && !otherPrices?.size)) return state;
  const latest = (assetId: string) => {
    const price = prices.get(assetId);
    const other = otherPrices?.get(assetId);
    return other && (!price || comparePriceObservations(other, price) > 0)
      ? other
      : price;
  };
  let changed = false;
  let borrowedPrice = false;
  const chains = current.map((chain) => {
    const nativeId = `${chain.chainId}/native`;
    const native =
      chain.nativeQuote || chain.assets.length > 0
        ? latest(nativeId)
        : undefined;
    const sharedNative =
      native &&
      shouldUseSharedPrice(native, chain.nativeQuote) &&
      shouldUseSharedPrice(
        native,
        chain.assets.find((asset) => asset.assetId === nativeId),
      )
        ? native
        : undefined;
    let updated: AssetPriceEvidence[] | undefined;
    for (const [index, asset] of chain.assets.entries()) {
      const shared =
        asset.kind === "native" ? sharedNative : latest(asset.assetId);
      if (!shared || !shouldUseSharedPrice(shared, asset)) continue;
      updated ??= [...chain.assets];
      updated[index] = shared;
      borrowedPrice ||=
        asset.phase !== "observed" ||
        comparePriceObservationTimes(shared, asset) > 0;
    }
    if (!updated && !sharedNative) return chain;
    changed = true;
    return {
      ...chain,
      assets: updated ?? chain.assets,
      ...(sharedNative ? { nativeQuote: sharedNative } : {}),
    };
  });
  if (!changed) return state;
  if ("snapshot" in state && state.snapshot) {
    return {
      ...state,
      snapshot: { ...state.snapshot, chains },
      ...(borrowedPrice ? { cached: true } : {}),
      ...(borrowedPrice && incoming && state.phase === "ready"
        ? { refreshFailed: true }
        : {}),
    };
  }
  return { ...state, chains, ...(borrowedPrice ? { stale: true } : {}) };
}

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
  const priceMisses = new Map<string, ObservedAssetPrice>();
  let snapshot: Snapshot = {
    selectedPrices: new Map(),
    enabledPrices: new Map(),
  };
  const priceIndexes = new WeakMap<
    ReadonlyMap<string, PricePresentationState>,
    ReadonlyMap<string, ObservedAssetPrice>
  >();
  const readPrimaryPrices = (
    states: ReadonlyMap<string, PricePresentationState>,
  ) => {
    let prices = priceIndexes.get(states);
    if (!prices) {
      prices = primaryPrices(states.values());
      priceIndexes.set(states, prices);
    }
    return prices;
  };
  const publish = (next: Snapshot) => {
    snapshot = next;
    for (const listener of listeners) listener();
  };
  const recordPriceMisses = (state: PricePresentationState): Snapshot => {
    const chains = priceChains(state);
    if (!chains) return snapshot;
    const added = new Map<string, ObservedAssetPrice>();
    const remember = (quote: ObservedAssetPrice) => {
      if (quote.entry.phase !== "missing") return;
      const prior = priceMisses.get(quote.assetId);
      if (prior && comparePriceObservationTimes(prior, quote) >= 0) return;
      priceMisses.delete(quote.assetId);
      priceMisses.set(quote.assetId, quote);
      added.set(quote.assetId, quote);
    };
    for (const chain of chains) {
      if (chain.nativeQuote) remember(chain.nativeQuote);
      for (const asset of chain.assets) {
        if (asset.phase === "observed") remember(asset);
      }
    }
    if (added.size === 0) return snapshot;
    while (priceMisses.size > MAX_PRICE_MISSES) {
      priceMisses.delete(priceMisses.keys().next().value!);
    }
    // Clear older quotes across scopes before a cached view can show them again.
    return {
      ...snapshot,
      selectedPrices: mapPricePresentations(snapshot.selectedPrices, (state) =>
        applyPriceMisses(state, added),
      ),
      enabledPrices: mapPricePresentations(snapshot.enabledPrices, (state) =>
        applyPriceMisses(state, added),
      ),
    };
  };
  const reconcileScopePrices = <
    State extends PricePresentationState,
    OtherState extends PricePresentationState,
  >(
    identity: string,
    state: State,
    current: ReadonlyMap<string, State>,
    other: ReadonlyMap<string, OtherState>,
  ) => {
    const input = applyPriceMisses(state, priceMisses);
    const published = applySharedPrices(input, readPrimaryPrices(current), {
      otherPrices: readPrimaryPrices(other),
    });
    const prices =
      current.size || other.size ? primaryPrices([published]) : undefined;
    return {
      current: boundedPricePresentations(
        prices?.size
          ? mapPricePresentations(current, (state) =>
              applySharedPrices(state, prices),
            )
          : current,
        identity,
        published,
      ),
      other: prices?.size
        ? mapPricePresentations(other, (state) =>
            applySharedPrices(state, prices),
          )
        : other,
    };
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
      const next = recordPriceMisses(state);
      const { current: selectedPrices, other: enabledPrices } =
        reconcileScopePrices(
          identity,
          state,
          next.selectedPrices,
          next.enabledPrices,
        );
      publish({ ...next, selectedPrices, enabledPrices });
    },
    publishEnabledPrices(
      identity: string,
      state: EnabledAssetPortfolioPricesPresentationState,
    ) {
      const next = recordPriceMisses(state);
      const { current: enabledPrices, other: selectedPrices } =
        reconcileScopePrices(
          identity,
          state,
          next.enabledPrices,
          next.selectedPrices,
        );
      publish({ ...next, selectedPrices, enabledPrices });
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
