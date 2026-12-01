import assert from "node:assert/strict";
import { test } from "node:test";

import { createAssetPortfolioPresentationStore } from "./assetPortfolioPresentation";
import type {
  AssetPriceEvidence,
  BatchedAssetPortfolioPriceChain,
  ObservedAssetPrice,
} from "./assetPortfolioPriceBatches";

const chainId = "eip155:1";
const nativeId = `${chainId}/native`;
const tokenId = `${chainId}/erc20:0x${"11".repeat(20)}`;

function quote(assetId: string, observedAtMs: number, price = 2_000_000n) {
  const kind = assetId === nativeId ? "native" : "erc20";
  return {
    assetId,
    kind,
    phase: "observed",
    entry: {
      assetId,
      kind,
      phase: "priced",
      currentUsdMicrodollars: price,
      previousUsdMicrodollars: null,
    },
    observedAtMs,
  } as const;
}

function miss(
  price: ObservedAssetPrice,
  observedAtMs: number,
): ObservedAssetPrice {
  const { assetId, kind } = price;
  return { ...price, observedAtMs, entry: { assetId, kind, phase: "missing" } };
}

function chain(
  assets: readonly AssetPriceEvidence[],
  nativeQuote?: ObservedAssetPrice,
): BatchedAssetPortfolioPriceChain {
  return {
    chainId,
    assets,
    ...(nativeQuote ? { nativeQuote } : {}),
    completedBatches: 1,
    failedBatches: 0,
  };
}

function priceScopes() {
  const store = createAssetPortfolioPresentationStore();
  return {
    store,
    select(chain: BatchedAssetPortfolioPriceChain, identity = "selected") {
      store.publishSelectedPrices(identity, {
        phase: "ready",
        snapshot: { chains: [chain], coverage: "complete", refreshedAtMs: 200 },
        cached: false,
      });
    },
    enable(chain: BatchedAssetPortfolioPriceChain, identity = "all") {
      store.publishEnabledPrices(identity, {
        phase: "ready",
        chains: [chain],
        stale: false,
      });
    },
    selected(identity = "selected") {
      const state = store.getSnapshot().selectedPrices.get(identity);
      return state?.phase === "ready" ? state : undefined;
    },
    enabled(identity = "all") {
      const state = store.getSnapshot().enabledPrices.get(identity);
      return state?.phase === "ready" || state?.phase === "loading"
        ? state
        : undefined;
    },
  };
}

test("both wallet scopes reuse newer matching token prices", () => {
  const { enabled, selected, select, enable, store } = priceScopes();
  const primary = quote(tokenId, 200);
  const olderPool = quote(tokenId, 100, 9_000_000n);
  const pool = {
    ...olderPool,
    entry: { ...olderPool.entry, source: "geckoterminal" },
  } as const;
  const displayed = () => enabled()?.chains?.[0]?.assets[0];

  enable(chain([primary]), "previous all networks request");
  store.publishEnabledPrices("all", {
    phase: "loading",
    chains: [chain([pool])],
    requestedAssetIds: [tokenId],
  });
  assert.deepEqual(displayed(), primary);
  select(chain([primary]));
  enable(chain([{ assetId: tokenId, kind: "erc20", phase: "unavailable" }]));
  assert.equal(enabled()?.stale, true);
  assert.deepEqual(displayed(), primary);

  enable(chain([miss(primary, 175)]));
  assert.deepEqual(displayed(), primary);
  const latest = quote(tokenId, 225, 3_000_000n);
  enable(chain([latest]));
  assert.deepEqual(selected()?.snapshot.chains[0]?.assets[0], latest);
  assert.equal(selected()?.refreshFailed, undefined);

  select(chain([pool]), "another selection");
  const switched = selected("another selection");
  assert.deepEqual(switched?.snapshot.chains[0]?.assets[0], latest);
  assert.ok(switched?.cached && switched.refreshFailed);

  const unsupported = {
    ...primary,
    entry: {
      assetId: tokenId,
      kind: "erc20",
      phase: "unavailable",
      reason: "unsupported-chain",
    },
  } as const;
  enable(chain([unsupported]));
  assert.deepEqual(displayed(), unsupported);
  const freshPool = { ...pool, observedAtMs: 300 };
  enable(chain([freshPool]));
  assert.deepEqual(displayed(), freshPool);
});

test("shares native prices through both the native row and token-only fallback", () => {
  const { enabled, selected, select, enable } = priceScopes();
  const older = quote(nativeId, 100, 1_000_000_000n);
  const latest = quote(nativeId, 200, 1_200_000_000n);
  const token = {
    assetId: tokenId,
    kind: "erc20",
    phase: "unavailable",
  } as const;
  select(chain([token], latest));
  enable(chain([older, token], older));
  assert.deepEqual(enabled()?.chains, [chain([latest, token], latest)]);
  assert.equal(enabled()?.stale, true);

  enable(chain([token]), "tokens only");
  assert.deepEqual(enabled("tokens only")?.chains, [chain([token], latest)]);
  assert.equal(enabled("tokens only")?.stale, false);

  enable(chain([latest, token], latest));
  const history = {
    ...latest,
    entry: { ...latest.entry, previousUsdMicrodollars: 900_000_000n },
  };
  select(chain([token], history));
  assert.deepEqual(enabled()?.chains, [chain([history, token], history)]);
  assert.equal(enabled()?.stale, false);

  select(chain([token], latest));
  assert.deepEqual(selected()?.snapshot.chains[0]?.nativeQuote, history);
  assert.equal(selected()?.cached, false);
  const conflicting = quote(nativeId, 200, 1_100_000_000n);
  select(chain([token], conflicting));
  assert.deepEqual(selected()?.snapshot.chains[0]?.nativeQuote, conflicting);
});

test("ProductStack presentation cache shares last good balances then withdraws them atomically", () => {
  const store = createAssetPortfolioPresentationStore();
  const portfolio = { account: { id: "account-a" } } as never;
  let notifications = 0;
  const unsubscribe = store.subscribe(() => {
    notifications += 1;
  });

  store.publishSelected({
    phase: "ready",
    portfolio,
    cached: false,
    refreshing: false,
  });
  store.publishEnabled({
    phase: "ready",
    portfolio: { chains: [] } as never,
    stale: false,
  });
  assert.equal(store.getSnapshot().selected?.phase, "ready");
  assert.equal(store.getSnapshot().enabled?.phase, "ready");

  store.withdrawBalanceEvidence();
  assert.equal(store.getSnapshot().selected, undefined);
  assert.equal(store.getSnapshot().enabled, undefined);
  assert.equal(notifications, 3);
  unsubscribe();
});

test("price presentation is reusable only by its exact account-free identity", () => {
  const store = createAssetPortfolioPresentationStore();
  store.publishSelectedPrices("base:ETH", {
    phase: "ready",
    snapshot: { chains: [] } as never,
    cached: false,
  });
  store.publishSelectedPrices("base:USDC", {
    phase: "error",
    requestedAssetIds: ["eip155:8453/erc20:usdc"],
  });

  assert.equal(
    store.getSnapshot().selectedPrices.get("base:ETH")?.phase,
    "ready",
  );
  assert.equal(
    store.getSnapshot().selectedPrices.get("base:USDC")?.phase,
    "error",
  );
  assert.equal(store.getSnapshot().selectedPrices.get("base:DAI"), undefined);
});

test("price presentation retention is bounded per scope", () => {
  const store = createAssetPortfolioPresentationStore();
  for (let index = 0; index < 40; index += 1) {
    store.publishSelectedPrices(`identity:${index}`, {
      phase: "error",
      requestedAssetIds: [],
    });
    store.publishEnabledPrices(`enabled:${index}`, {
      phase: "error",
      requestedAssetIds: [],
    });
  }

  assert.equal(store.getSnapshot().selectedPrices.size, 32);
  assert.equal(store.getSnapshot().enabledPrices.size, 32);
  assert.equal(store.getSnapshot().selectedPrices.has("identity:0"), false);
  assert.equal(store.getSnapshot().selectedPrices.has("identity:39"), true);
});

test("a confirmed miss clears older prices across scopes and request identities", () => {
  const { enabled, selected, select, enable } = priceScopes();
  const native = quote(nativeId, 100);
  const token = quote(tokenId, 100);
  const unaffected = quote(`${chainId}/erc20:0x${"22".repeat(20)}`, 100);
  const original = chain([native, token, unaffected], native);
  const nativeMiss = miss(native, 200);
  const tokenMiss = miss(token, 200);

  select(original);
  select(original, "other selection");
  enable(original);
  select(chain([token], nativeMiss));
  assert.deepEqual(enabled()?.chains, [
    chain([nativeMiss, token, unaffected], nativeMiss),
  ]);
  assert.deepEqual(
    selected("other selection")?.snapshot.chains[0]?.nativeQuote,
    nativeMiss,
  );
  enable(original);
  assert.deepEqual(enabled()?.chains?.[0]?.nativeQuote, nativeMiss);

  enable(chain([nativeMiss, tokenMiss, unaffected], nativeMiss));
  select(original);
  assert.deepEqual(selected()?.snapshot.chains[0]?.assets, [
    nativeMiss,
    tokenMiss,
    unaffected,
  ]);

  let offset: number | undefined;
  const provisionalQuote = {
    ...quote(tokenId, 50),
    readSettledObservationTime: () =>
      offset === undefined ? undefined : offset + 50,
  };
  const provisionalMiss = {
    ...miss(token, 51),
    readSettledObservationTime: () =>
      offset === undefined ? undefined : offset + 51,
  };
  enable(chain([provisionalQuote]));
  assert.deepEqual(enabled()?.chains?.[0]?.assets[0], provisionalQuote);
  select(chain([provisionalMiss]));
  assert.deepEqual(enabled()?.chains?.[0]?.assets[0], provisionalMiss);

  offset = 500;
  const newerQuote = quote(tokenId, 552);
  enable(chain([newerQuote]));
  assert.deepEqual(enabled()?.chains?.[0]?.assets[0], newerQuote);
  const newerMiss = miss(token, 553);
  select(chain([newerMiss]));
  enable(chain([provisionalQuote]));
  assert.deepEqual(enabled()?.chains?.[0]?.assets[0], newerMiss);
});
