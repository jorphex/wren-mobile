import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";

import type { SQLiteDatabase } from "expo-sqlite";

import {
  readAssetPortfolioAuthority,
  type AssetPortfolioSnapshot,
} from "../../application/assetPortfolio";
import { createAssetPortfolioPresentationStore } from "../../application/assetPortfolioPresentation";
import {
  mergeCachedAssetPortfolioPriceSnapshot,
  reconcileRetainedPriceQuotes,
  refreshBatchedAssetPortfolioPrices,
  retainUnresolvedPriceQuotes,
  type BatchedAssetPortfolioPriceChain,
  type BatchedAssetPortfolioPriceSnapshot,
  type ObservedAssetPrice,
  type PriceableAssetPortfolio,
} from "../../application/assetPortfolioPriceBatches";
import { createWatchOnlyAccount } from "../../domain/account";
import { createErc20BalanceSnapshot } from "../../domain/asset";
import { createNativeBalanceSnapshot } from "../../domain/balance";
import { MAX_PRICE_OBSERVATION_TIME_MS } from "../../domain/assetPortfolioPrice";
import { createEvmChain, type Eip155ChainId } from "../../domain/chain";
import { migratePublicDatabase } from "./migrations";
import {
  saveWatchOnlyAccount,
  removeWatchOnlyAccount,
} from "./watchOnlyAccounts";
import {
  readCachedAssetPortfolio,
  saveAssetBalanceObservations,
} from "./assetBalanceObservations";
import {
  readCachedAssetPortfolioPrices,
  reserveAssetPriceObservationTime,
  saveAssetPriceObservations,
} from "./assetPriceObservations";
import { deleteCustomEvmChain, saveEvmChainConfig } from "./chains";

function adapter(database: DatabaseSync): SQLiteDatabase {
  const sqlite = {
    async execAsync(sql: string) {
      database.exec(sql);
    },
    async runAsync(sql: string, parameters?: unknown) {
      const statement = database.prepare(sql);
      return parameters === undefined
        ? statement.run()
        : statement.run(parameters as Record<string, string | number | null>);
    },
    async getFirstAsync(sql: string, parameters?: unknown) {
      const statement = database.prepare(sql);
      return parameters === undefined
        ? statement.get()
        : statement.get(parameters as Record<string, string | number | null>);
    },
    async getAllAsync(sql: string, parameters?: unknown) {
      const statement = database.prepare(sql);
      if (Array.isArray(parameters)) return statement.all(...parameters);
      return parameters === undefined
        ? statement.all()
        : statement.all(parameters as Record<string, string | number | null>);
    },
    async withExclusiveTransactionAsync(
      operation: (transaction: SQLiteDatabase) => Promise<void>,
    ) {
      database.exec("BEGIN EXCLUSIVE");
      try {
        await operation(sqlite as unknown as SQLiteDatabase);
        database.exec("COMMIT");
      } catch (error) {
        database.exec("ROLLBACK");
        throw error;
      }
    },
  };
  return sqlite as unknown as SQLiteDatabase;
}

async function openDatabase(context: TestContext) {
  const native = new DatabaseSync(":memory:");
  context.after(() => native.close());
  const database = adapter(native);
  await migratePublicDatabase(database);
  return { native, database };
}

function priceChain(
  chainId: Eip155ChainId,
  observedAtMs: number,
  ...entries: readonly ObservedAssetPrice["entry"][]
): BatchedAssetPortfolioPriceChain {
  return {
    chainId,
    completedBatches: 1,
    failedBatches: 0,
    assets: entries.map((entry) => ({
      assetId: entry.assetId,
      kind: entry.kind,
      phase: "observed",
      entry,
      observedAtMs,
    })),
  };
}

function priceSnapshot(
  refreshedAtMs: number,
  ...chains: readonly BatchedAssetPortfolioPriceChain[]
): BatchedAssetPortfolioPriceSnapshot {
  return { chains, coverage: "complete", refreshedAtMs };
}

function nativePrice(chainId: Eip155ChainId, price?: bigint) {
  const native = { assetId: `${chainId}/native`, kind: "native" } as const;
  return price === undefined
    ? { ...native, phase: "missing" as const }
    : {
        ...native,
        phase: "priced" as const,
        currentUsdMicrodollars: price,
        previousUsdMicrodollars: null,
      };
}

test("publishes only exact-account, chain, and RPC-matched cached balances", async () => {
  const native = new DatabaseSync(":memory:");
  const database = adapter(native);
  await migratePublicDatabase(database);
  const account = createWatchOnlyAccount(
    "0x0000000000000000000000000000000000000001",
  );
  await saveWatchOnlyAccount(database, account);
  const authority = await readAssetPortfolioAuthority(database);
  const balance = createNativeBalanceSnapshot({
    address: account.address,
    chainId: authority.chain.id,
    quantity: "0x2a",
    currencySymbol: authority.chain.nativeCurrency.symbol,
    currencyDecimals: authority.chain.nativeCurrency.decimals,
    block: "0x10",
    retrievedAtMs: 100,
  });
  const portfolio: AssetPortfolioSnapshot = Object.freeze({
    account,
    chain: authority.chain,
    nativeBalance: {
      phase: "ready" as const,
      snapshot: {
        balance,
        anchor: {
          number: 16n,
          hash: `0x${"11".repeat(32)}` as `0x${string}`,
        },
      },
    },
    balanceCoverage: { native: true, scheduledAssetIds: [], assetIds: [] },
    tokens: [],
    refreshedAtMs: 100,
  });
  await saveAssetBalanceObservations(database, portfolio);
  const cached = await readCachedAssetPortfolio(database, authority);
  assert.ok(cached && cached.nativeBalance.phase === "ready");
  assert.equal(cached.nativeBalance.snapshot.balance.baseUnits, 42n);
  const changedChain = createEvmChain({
    ...authority.chain,
    rpcEndpoints: [
      { id: "changed", url: "https://changed.example/", enabled: true },
    ],
  });
  assert.equal(
    await readCachedAssetPortfolio(database, {
      ...authority,
      chain: changedChain,
    }),
    undefined,
  );
  await removeWatchOnlyAccount(database, account);
  assert.equal(
    native
      .prepare("SELECT count(*) AS count FROM asset_balance_observations")
      .get()?.count,
    0,
  );
  native.close();
});

test("keeps valid cached prices alongside malformed rows", async (context) => {
  const { database, native } = await openDatabase(context);
  const chainId = "eip155:1";
  const nativeId = `${chainId}/native`;
  const tokenId = `${chainId}/erc20:0x0000000000000000000000000000000000000001`;
  const wrongKindId = `${chainId}/erc20:0x0000000000000000000000000000000000000002`;
  const invalidPriceId = `${chainId}/erc20:0x0000000000000000000000000000000000000003`;
  const insert = native.prepare(
    `INSERT INTO asset_price_observations
       (chain_id, asset_id, kind, entry_phase, current_usd_micros, retrieved_at)
     VALUES (?, ?, ?, 'priced', ?, ?)`,
  );
  insert.run(chainId, nativeId, "native", "1000000", 200);
  insert.run(chainId, tokenId, "erc20", "2000000", 100);
  insert.run(chainId, wrongKindId, "native", "3000000", 400);

  const readPrices = (ids: readonly string[]) =>
    readCachedAssetPortfolioPrices(database, chainId, ids);
  const nativeOnly = await readPrices([nativeId]);
  assert.equal(nativeOnly?.chains[0]?.nativeQuote?.entry.phase, "priced");
  assert.equal(nativeOnly?.coverage, "complete");
  assert.equal(nativeOnly?.refreshedAtMs, 200);

  insert.run(chainId, invalidPriceId, "erc20", "invalid", 500);
  const cached = await readPrices([
    nativeId,
    tokenId,
    wrongKindId,
    invalidPriceId,
  ]);
  assert.deepEqual(
    cached?.chains[0]?.assets.map(({ assetId, kind, phase }) => [
      assetId,
      kind,
      phase,
    ]),
    [
      [nativeId, "native", "observed"],
      [tokenId, "erc20", "observed"],
      [wrongKindId, "erc20", "unavailable"],
      [invalidPriceId, "erc20", "unavailable"],
    ],
  );
  assert.equal(cached?.coverage, "partial");
  assert.equal(cached?.refreshedAtMs, 200);

  native
    .prepare(
      "UPDATE asset_price_observations SET kind = 'erc20' WHERE asset_id = ?",
    )
    .run(nativeId);
  const tokenOnly = await readPrices([nativeId, tokenId]);
  assert.equal(tokenOnly?.chains[0]?.nativeQuote, undefined);
  assert.equal(tokenOnly?.chains[0]?.assets[0]?.phase, "unavailable");
  assert.equal(tokenOnly?.chains[0]?.assets[1]?.phase, "observed");
  assert.equal(tokenOnly?.refreshedAtMs, 100);
  assert.equal(await readPrices([nativeId]), undefined);
});

test("reads requested prices and native fallback past unrelated cache rows", async (context) => {
  const { database, native } = await openDatabase(context);
  const chainId = "eip155:1";
  const nativeId = `${chainId}/native`;
  const insert = native.prepare(
    `INSERT INTO asset_price_observations
       (chain_id, asset_id, kind, entry_phase, current_usd_micros, retrieved_at)
     VALUES (?, ?, ?, 'priced', '1000000', 200)`,
  );
  const tokenIds = Array.from(
    { length: 19 },
    (_, index) =>
      `${chainId}/erc20:0x${(index + 1).toString(16).padStart(40, "0")}`,
  );
  for (const tokenId of tokenIds) insert.run(chainId, tokenId, "erc20");
  insert.run(chainId, nativeId, "native");

  const requestedId = tokenIds.at(-1)!;
  const cached = await readCachedAssetPortfolioPrices(database, chainId, [
    requestedId,
  ]);
  assert.equal(cached?.chains[0]?.nativeQuote?.assetId, nativeId);
  assert.equal(cached?.chains[0]?.assets[0]?.assetId, requestedId);
  assert.equal(cached?.chains[0]?.assets[0]?.phase, "observed");
});

test("merges partial disk and retained prices using each asset's observation time", async (context) => {
  const { database, native } = await openDatabase(context);
  const chainId = "eip155:1";
  const nativeId = `${chainId}/native`;
  const firstToken = `${chainId}/erc20:0x0000000000000000000000000000000000000001`;
  const secondToken = `${chainId}/erc20:0x0000000000000000000000000000000000000002`;
  const upsert = native.prepare(
    `INSERT OR REPLACE INTO asset_price_observations
       (chain_id, asset_id, kind, entry_phase, current_usd_micros, retrieved_at)
     VALUES (?, ?, ?, 'priced', ?, ?)`,
  );
  upsert.run(chainId, nativeId, "native", "1000000", 200);
  upsert.run(chainId, firstToken, "erc20", "2000000", 200);
  upsert.run(chainId, secondToken, "erc20", "3000000", 200);
  const readPrices = () =>
    readCachedAssetPortfolioPrices(database, chainId, [
      nativeId,
      firstToken,
      secondToken,
    ]);
  const retained = await readPrices();
  assert.ok(retained);

  upsert.run(chainId, nativeId, "native", "4000000", 300);
  upsert.run(chainId, firstToken, "erc20", "invalid", 350);
  upsert.run(chainId, secondToken, "erc20", "1000000", 150);
  const partial = await readPrices();
  assert.ok(partial);
  const merged = mergeCachedAssetPortfolioPriceSnapshot(partial, retained);
  const values = (snapshot: typeof merged) =>
    snapshot.chains[0]?.assets.map((asset) =>
      asset.phase === "observed" && asset.entry.phase === "priced"
        ? asset.entry.currentUsdMicrodollars
        : undefined,
    );
  assert.deepEqual(values(merged), [4_000_000n, 2_000_000n, 3_000_000n]);
  assert.equal(merged.coverage, "complete");

  upsert.run(chainId, firstToken, "erc20", "5000000", 250);
  const next = await readPrices();
  assert.ok(next);
  const updated = mergeCachedAssetPortfolioPriceSnapshot(next, merged);
  assert.deepEqual(values(updated), [4_000_000n, 5_000_000n, 3_000_000n]);
  assert.equal(updated.refreshedAtMs, 300);

  native
    .prepare(
      "UPDATE asset_price_observations SET previous_usd_micros = '2500000' WHERE asset_id = ?",
    )
    .run(firstToken);
  const withHistory = await readPrices();
  const completeQuote = withHistory?.chains[0]?.assets[1];
  assert.ok(withHistory && completeQuote?.phase === "observed");
  assert.equal(completeQuote.entry.phase, "priced");
  assert.equal(completeQuote.entry.previousUsdMicrodollars, 2_500_000n);
  assert.deepEqual(
    mergeCachedAssetPortfolioPriceSnapshot(withHistory, updated).chains[0]
      ?.assets[1],
    completeQuote,
  );
  const offline = await reconcileRetainedPriceQuotes(
    database,
    [
      {
        chainId,
        assets: [{ assetId: firstToken, kind: "erc20", phase: "unavailable" }],
        completedBatches: 0,
        failedBatches: 1,
      },
    ],
    updated.chains,
  );
  assert.deepEqual(offline.chains[0]?.assets[0], completeQuote);

  const tokenOnly = await reconcileRetainedPriceQuotes(
    database,
    [
      {
        chainId,
        assets: [completeQuote],
        completedBatches: 1,
        failedBatches: 0,
      },
    ],
    undefined,
  );
  assert.deepEqual(
    tokenOnly.chains[0]?.nativeQuote,
    withHistory.chains[0]?.nativeQuote,
  );
  assert.equal(tokenOnly.retainedPrices, false);

  native
    .prepare(
      "UPDATE asset_price_observations SET entry_phase = 'missing', current_usd_micros = NULL, previous_usd_micros = NULL, retrieved_at = 260 WHERE asset_id = ?",
    )
    .run(firstToken);
  const missing = await readPrices();
  assert.ok(missing);
  const cleared = mergeCachedAssetPortfolioPriceSnapshot(missing, updated)
    .chains[0]?.assets[1];
  assert.equal(cleared?.phase === "observed" && cleared.entry.phase, "missing");
});

let nextPriceTestTime = 1_790_000_000_000;

async function openPriceFixture(context: TestContext) {
  // Provider caches are shared across refreshes, so each scenario starts after expiry.
  const now = nextPriceTestTime;
  nextPriceTestTime += 60 * 60_000;
  context.mock.timers.enable({ apis: ["Date"], now });
  let wallOffset = 0;
  context.mock.method(performance, "now", () => Date.now() + wallOffset);
  const { database, native } = await openDatabase(context);
  const {
    chain,
    catalog: [catalog],
  } = await readAssetPortfolioAuthority(database);
  assert.ok(catalog);
  const token = catalog.definition;
  const address = createWatchOnlyAccount(
    "0x0000000000000000000000000000000000000001",
  ).address;
  const anchor = { number: 16n, hash: `0x${"11".repeat(32)}` as const };
  const portfolio: PriceableAssetPortfolio = {
    chain,
    nativeBalance: {
      phase: "ready",
      snapshot: {
        anchor,
        balance: createNativeBalanceSnapshot({
          address,
          chainId: chain.id,
          quantity: "0x1",
          currencySymbol: chain.nativeCurrency.symbol,
          currencyDecimals: chain.nativeCurrency.decimals,
          block: "0x10",
          retrievedAtMs: now,
        }),
      },
    },
    tokens: [
      {
        catalog,
        balance: {
          phase: "ready",
          snapshot: createErc20BalanceSnapshot({
            definition: token,
            accountAddress: address,
            baseUnits: 1n,
            anchor,
            retrievedAtMs: now,
          }),
        },
      },
    ],
  };
  const prices = { native: 1000, token: 2 };
  const emptyPools = { data: [] };
  const market: {
    primary: { native?: number; token?: number } | undefined;
    pools: unknown;
    history:
      | ((url: URL, signal: AbortSignal | undefined) => void | Promise<void>)
      | undefined;
  } = { primary: prices, pools: emptyPools, history: undefined };
  const tokenAddress = token.contractAddress.toLowerCase();
  context.mock.method(
    globalThis,
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.hostname !== "coins.llama.fi") {
        if (!market.pools) throw new Error("Pool provider offline");
        return Response.json(market.pools);
      }
      const primary = market.primary;
      if (!primary) throw new Error("Primary provider offline");
      if (url.pathname.startsWith("/prices/historical/")) {
        await market.history?.(url, init?.signal ?? undefined);
      }
      return Response.json({
        coins: {
          ...(primary.native
            ? { "coingecko:ethereum": { price: primary.native } }
            : {}),
          ...(primary.token
            ? { [`ethereum:${tokenAddress}`]: { price: primary.token } }
            : {}),
        },
      });
    },
  );

  return {
    database,
    native,
    portfolio,
    token,
    tokenAddress,
    now,
    market,
    prices,
    emptyPools,
    read: () => refreshBatchedAssetPortfolioPrices(database, [portfolio]),
    disk: async () => {
      const cache = await readCachedAssetPortfolioPrices(database, chain.id, [
        `${chain.id}/native`,
        token.assetId,
      ]);
      assert.ok(cache?.chains[0]);
      return cache.chains[0];
    },
    setWallTime(time: number) {
      wallOffset += Date.now() - time;
      context.mock.timers.setTime(time);
    },
  };
}

test("retains prices during provider outages and clears a confirmed miss across scopes", async (context) => {
  const { database, market, emptyPools, read, disk } =
    await openPriceFixture(context);
  const healthy = await read();
  const initial = await disk();
  const presentation = createAssetPortfolioPresentationStore();
  presentation.publishSelectedPrices("ethereum", {
    phase: "ready",
    snapshot: healthy,
    cached: false,
  });

  market.primary = undefined;
  market.pools = undefined;
  const offline = await read();
  assert.equal(offline.coverage, "unavailable");
  const restored = await reconcileRetainedPriceQuotes(
    database,
    offline.chains,
    undefined,
  );
  assert.deepEqual(restored.chains[0]?.assets, initial.assets);
  assert.equal(restored.retainedPrices, true);
  assert.deepEqual(await disk(), initial);

  market.primary = { native: 1100 };
  for (const unresolvedPools of [
    undefined,
    { data: [{}] },
    { data: [], errors: [{ status: "503" }] },
  ]) {
    market.pools = unresolvedPools;
    context.mock.timers.tick(60_000);
    const partial = await read();
    assert.equal(partial.coverage, "partial");
    assert.deepEqual((await disk()).assets, [
      partial.chains[0]?.assets[0],
      initial.assets[1],
    ]);
  }

  market.pools = emptyPools;
  context.mock.timers.tick(60_000);
  const missing = await read();
  const tokenMiss = (await disk()).assets[1];
  assert.equal(
    tokenMiss?.phase === "observed" && tokenMiss.entry.phase,
    "missing",
  );
  presentation.publishEnabledPrices("all", {
    phase: "ready",
    chains: missing.chains,
  });
  const selected = presentation.getSnapshot().selectedPrices.get("ethereum");
  assert.equal(selected?.phase, "ready");
  assert.deepEqual(selected.snapshot.chains[0]?.assets[1], tokenMiss);
});

test("a late refresh cannot overwrite a newer native miss after the wall clock moves back", async (context) => {
  const { database, portfolio, token, now, market, read, disk, setWallTime } =
    await openPriceFixture(context);
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  market.history = () => {
    started.resolve();
    return release.promise;
  };
  const older = read();
  await started.promise;

  const corrected = now - 60_000;
  setWallTime(corrected);
  market.primary = { token: 2 };
  let historicalTime: string | undefined;
  market.history = (url) => {
    historicalTime = url.pathname.split("/")[3];
  };
  try {
    const newer = await refreshBatchedAssetPortfolioPrices(database, [
      { ...portfolio, nativeBalance: { phase: "unavailable" } },
    ]);
    assert.deepEqual(
      newer.chains[0]?.assets.map(({ assetId }) => assetId),
      [token.assetId],
    );
    assert.equal(newer.chains[0]?.nativeQuote?.entry.phase, "missing");
    assert.deepEqual((await disk()).nativeQuote, newer.chains[0]?.nativeQuote);
    assert.equal(historicalTime, String(corrected / 1_000 - 86_400));
  } finally {
    release.resolve();
    await older;
  }
  const lateQuote = (await older).chains[0]?.nativeQuote;
  const persisted = (await disk()).nativeQuote;
  assert.equal(lateQuote?.entry.phase, "priced");
  assert.ok(
    persisted?.entry.phase === "missing" &&
      persisted.observedAtMs > lateQuote.observedAtMs,
  );

  market.primary = undefined;
  market.pools = undefined;
  const offline = await read();
  const restored = await reconcileRetainedPriceQuotes(
    database,
    offline.chains,
    undefined,
  );
  assert.deepEqual(restored.chains[0]?.nativeQuote, persisted);
});

test("persists a price or confirmed miss when optional history is cancelled", async (context) => {
  const { database, portfolio, market, prices, disk } =
    await openPriceFixture(context);
  for (const [primary, expected] of [
    [{ token: 2 }, "missing"],
    [prices, "priced"],
  ] as const) {
    const started = Promise.withResolvers<void>();
    market.primary = primary;
    market.history = (_, signal) =>
      new Promise((_, reject) => {
        assert.ok(signal);
        signal.addEventListener(
          "abort",
          () => reject(new Error("Cancelled history")),
          { once: true },
        );
        started.resolve();
      });
    const controller = new AbortController();
    let progress: BatchedAssetPortfolioPriceSnapshot | undefined;
    const cancelled = refreshBatchedAssetPortfolioPrices(
      database,
      [portfolio],
      {
        signal: controller.signal,
        canPersist: () => !controller.signal.aborted,
        onProgress: (snapshot) => {
          progress = snapshot;
        },
      },
    );
    await started.promise;
    controller.abort();
    await assert.rejects(cancelled, { code: "cancelled" });
    const saved = await disk();
    assert.equal(saved.nativeQuote?.entry.phase, expected);
    assert.deepEqual(saved.assets, progress?.chains[0]?.assets);
  }
});

test("a confirmed miss survives an unreadable SQLite clock and reconciles when it recovers", async (context) => {
  const { native, portfolio, now, market, prices, read, disk, setWallTime } =
    await openPriceFixture(context);
  const initial = await read();
  setWallTime(now - 60_000);
  const reopened = adapter(native);
  const readFirst = reopened.getFirstAsync.bind(reopened);
  let seedAvailable = false;
  context.mock.method(reopened, "getFirstAsync", async (sql: string) => {
    if (!seedAvailable && sql.includes("MAX(retrieved_at)")) {
      throw new Error("Price ordering temporarily unavailable");
    }
    return readFirst(sql);
  });
  const refresh = () =>
    refreshBatchedAssetPortfolioPrices(reopened, [portfolio]);

  market.primary = { token: 2 };
  const deferred = await refresh();
  const pendingMiss = deferred.chains[0]?.nativeQuote;
  assert.ok(
    pendingMiss?.entry.phase === "missing" &&
      pendingMiss.readSettledObservationTime,
  );
  assert.equal(pendingMiss.readSettledObservationTime(), undefined);
  assert.deepEqual((await disk()).nativeQuote, initial.chains[0]?.nativeQuote);

  market.primary = undefined;
  market.pools = undefined;
  seedAvailable = true;
  const offline = await refresh();
  const saved = (await disk()).nativeQuote;
  assert.ok(saved?.entry.phase === "missing");
  assert.equal(saved.observedAtMs, pendingMiss.readSettledObservationTime());
  assert.equal(
    saved.observedAtMs,
    initial.chains[0]!.nativeQuote!.observedAtMs + 1,
  );
  const restored = await reconcileRetainedPriceQuotes(
    reopened,
    offline.chains,
    initial.chains,
  );
  assert.deepEqual(restored.chains[0]?.nativeQuote, saved);

  market.primary = prices;
  const fresh = await refresh();
  const latest = await reconcileRetainedPriceQuotes(
    reopened,
    offline.chains,
    restored.chains,
  );
  assert.deepEqual(latest.chains[0]?.assets, fresh.chains[0]?.assets);
});

test("pool prices yield to committed quotes on expiry and when a newer primary quote arrives", async (context) => {
  const { database, market, prices, tokenAddress, read, disk } =
    await openPriceFixture(context);
  await read();
  const stored = (await disk()).assets[1];
  const address = `0x${"33".repeat(20)}`;
  market.primary = undefined;
  market.pools = {
    data: [
      {
        type: "pool",
        id: `eth_${address}`,
        attributes: {
          address,
          reserve_in_usd: "50000",
          volume_usd: { h24: "2000" },
          transactions: { h24: { buys: 2, sells: 3 } },
          base_token_price_usd: "9",
        },
        relationships: {
          base_token: { data: { type: "token", id: `eth_${tokenAddress}` } },
        },
      },
    ],
  };

  const pool = await read();
  assert.equal(pool.chains[0]?.assets[0]?.phase, "unavailable");
  const poolQuote = pool.chains[0]?.assets[1];
  assert.ok(
    poolQuote?.phase === "observed" && poolQuote.entry.phase === "priced",
  );
  assert.equal(poolQuote.entry.source, "geckoterminal");
  assert.equal(poolQuote.entry.currentUsdMicrodollars, 9_000_000n);
  assert.deepEqual((await disk()).assets[1], stored);
  assert.deepEqual(
    (await reconcileRetainedPriceQuotes(database, pool.chains, undefined))
      .chains[0]?.assets[1],
    poolQuote,
  );
  context.mock.timers.tick(60_000);
  assert.deepEqual((await read()).chains[0]?.assets[1], poolQuote);
  const delayedRead = {
    ...database,
    getAllAsync: (...args: Parameters<SQLiteDatabase["getAllAsync"]>) => {
      context.mock.timers.tick(10 * 60_000);
      return database.getAllAsync(...args);
    },
  } as SQLiteDatabase;
  const expired = await reconcileRetainedPriceQuotes(
    delayedRead,
    pool.chains,
    undefined,
  );
  assert.deepEqual(expired.chains[0]?.assets[1], stored);
  assert.equal(expired.retainedPrices, true);

  const renewed = await read();
  const renewedQuote = renewed.chains[0]?.assets[1];
  assert.ok(
    renewedQuote?.phase === "observed" && renewedQuote.entry.phase === "priced",
  );
  assert.equal(renewedQuote.entry.source, "geckoterminal");
  market.primary = prices;
  context.mock.timers.tick(60_000);
  const latest = (await read()).chains[0]?.assets[1];
  assert.ok(
    latest?.phase === "observed" &&
      latest.observedAtMs > renewedQuote.observedAtMs,
  );
  const reconciled = await reconcileRetainedPriceQuotes(
    database,
    renewed.chains,
    undefined,
  );
  assert.deepEqual(reconciled.chains[0]?.assets[1], latest);
  assert.deepEqual(
    retainUnresolvedPriceQuotes(renewed.chains, reconciled.chains)[0]
      ?.assets[1],
    latest,
  );
});

test("a queued observation for a deleted custom chain leaves valid writes intact", async (context) => {
  const { database } = await openDatabase(context);
  const custom = createEvmChain({
    id: "eip155:31337",
    name: "Local chain",
    nativeCurrency: { name: "Local Ether", symbol: "LETH", decimals: 18 },
    rpcEndpoints: [
      { id: "local", url: "https://rpc.local.example", enabled: true },
    ],
    source: "custom",
    enabled: true,
    testnet: true,
  });
  await saveEvmChainConfig(database, custom);

  const ethereumId = "eip155:1";
  const customAsset = `${custom.id}/native`;
  const ethereumEntry = nativePrice(ethereumId, 2_000_000_000n);
  const reservation = await reserveAssetPriceObservationTime(database);
  const { observedAtMs } = reservation;
  const snapshot = priceSnapshot(
    observedAtMs,
    priceChain(custom.id, observedAtMs, {
      assetId: customAsset,
      kind: "native",
      phase: "unavailable",
      reason: "testnet",
    }),
    priceChain(ethereumId, observedAtMs, ethereumEntry),
  );
  const writing = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const withTransaction = database.withExclusiveTransactionAsync.bind(database);
  context.mock.method(
    database,
    "withExclusiveTransactionAsync",
    async (write: Parameters<typeof withTransaction>[0]) => {
      writing.resolve();
      await release.promise;
      await withTransaction(write);
    },
    { times: 1 },
  );
  const save = saveAssetPriceObservations(database, snapshot, "all", {
    localTime: reservation.localTime,
    defer: false,
  });
  await writing.promise;
  try {
    await deleteCustomEvmChain(database, custom.id);
  } finally {
    release.resolve();
  }
  await save;
  assert.deepEqual(
    (
      await readCachedAssetPortfolioPrices(database, ethereumId, [
        ethereumEntry.assetId,
      ])
    )?.chains[0]?.nativeQuote?.entry,
    ethereumEntry,
  );
  assert.equal(
    await readCachedAssetPortfolioPrices(database, custom.id, [customAsset]),
    undefined,
  );
});

test("a cache read joins an identical pending write and retries after rollback", async (context) => {
  const { database } = await openDatabase(context);
  const { localTime, observedAtMs } =
    await reserveAssetPriceObservationTime(database);
  const chainId = "eip155:1";
  const miss = nativePrice(chainId);
  const price = priceChain(chainId, observedAtMs, miss);
  const snapshot = priceSnapshot(observedAtMs, price);
  const writeStarted = Promise.withResolvers<void>();
  const releaseWrite = Promise.withResolvers<void>();
  const withTransaction = database.withExclusiveTransactionAsync.bind(database);
  let attempts = 0;
  context.mock.method(
    database,
    "withExclusiveTransactionAsync",
    async (write: Parameters<typeof withTransaction>[0]) => {
      if (++attempts === 1) {
        writeStarted.resolve();
        await releaseWrite.promise;
        await withTransaction(async (transaction) => {
          await write(transaction);
          throw new Error("Temporary cache write failure");
        });
        return;
      }
      await withTransaction(write);
    },
  );

  const saving = assert.rejects(
    saveAssetPriceObservations(database, snapshot, "all", {
      localTime,
      defer: false,
    }),
    /Temporary cache write failure/u,
  );
  await writeStarted.promise;
  const read = () =>
    readCachedAssetPortfolioPrices(database, chainId, [miss.assetId]);
  const readOtherChain = () =>
    readCachedAssetPortfolioPrices(database, "eip155:10", ["eip155:10/native"]);
  const overlapping = read();
  let unrelatedReadFinished = false;
  const otherChain = readOtherChain().then((value) => {
    unrelatedReadFinished = true;
    return value;
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  const finishedBeforeRelease = unrelatedReadFinished;
  releaseWrite.resolve();
  await saving;
  assert.equal(await otherChain, undefined);
  assert.ok(finishedBeforeRelease);
  assert.equal(await overlapping, undefined);
  assert.equal(attempts, 1);

  assert.equal(await readOtherChain(), undefined);
  assert.equal(attempts, 1);
  assert.deepEqual((await read())?.chains[0]?.assets, price.assets);
  assert.equal(attempts, 2);
});

test("finishes requested price work while unrelated cache writes retry", async (context) => {
  const { database, native } = await openDatabase(context);
  const ethereum = "eip155:1";
  const base = "eip155:8453";
  const ethereumAsset = `${ethereum}/native`;
  const baseAsset = `${base}/native`;
  native.exec(`INSERT INTO asset_price_observations
    (chain_id, asset_id, kind, entry_phase, current_usd_micros, retrieved_at)
    VALUES ('${base}', '${baseAsset}', 'native', 'priced', '1000000000', 100)`);

  const earlier = await reserveAssetPriceObservationTime(database);
  const missedChain = priceChain(
    ethereum,
    earlier.observedAtMs,
    nativePrice(ethereum),
  );
  await saveAssetPriceObservations(
    database,
    priceSnapshot(earlier.observedAtMs, missedChain),
    "all",
    { localTime: earlier.localTime, defer: true },
  );

  const writing = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const withTransaction = database.withExclusiveTransactionAsync.bind(database);
  context.mock.method(
    database,
    "withExclusiveTransactionAsync",
    async (write: Parameters<typeof withTransaction>[0]) => {
      writing.resolve();
      await release.promise;
      await withTransaction(write);
    },
  );
  const current = await reserveAssetPriceObservationTime(database);
  let saved = false;
  const save = saveAssetPriceObservations(
    database,
    {
      chains: [
        {
          chainId: base,
          assets: [
            { assetId: baseAsset, kind: "native", phase: "unavailable" },
          ],
          completedBatches: 0,
          failedBatches: 1,
        },
      ],
      coverage: "unavailable",
      refreshedAtMs: current.observedAtMs,
    },
    "all",
    { localTime: current.localTime, defer: false },
  ).then(() => {
    saved = true;
  });
  await writing.promise;
  try {
    const fallback = await readCachedAssetPortfolioPrices(database, base, [
      baseAsset,
    ]);
    assert.equal(fallback?.chains[0]?.nativeQuote?.entry.phase, "priced");
    assert.equal(saved, true);
  } finally {
    release.resolve();
    await save;
    const recovered = await readCachedAssetPortfolioPrices(database, ethereum, [
      ethereumAsset,
    ]);
    assert.deepEqual(recovered?.chains[0]?.nativeQuote, missedChain.assets[0]);
  }
});

test("ignores and replaces invalid price timestamps without resetting valid order", async (context) => {
  context.mock.timers.enable({ apis: ["Date"], now: 1_000 });
  const { database, native } = await openDatabase(context);
  const chainId = "eip155:1";
  const assetId = `${chainId}/native`;
  const tokenId = `${chainId}/erc20:0x${"11".repeat(20)}`;
  const unsafeTokenId = `${chainId}/erc20:0x${"22".repeat(20)}`;
  native
    .prepare(
      `INSERT INTO asset_price_observations
       (chain_id, asset_id, kind, entry_phase, retrieved_at)
       VALUES (?, ?, 'native', 'missing', ?),
              (?, ?, 'erc20', 'missing', 5000),
              (?, ?, 'erc20', 'missing', 9223372036854775807)`,
    )
    .run(
      chainId,
      assetId,
      MAX_PRICE_OBSERVATION_TIME_MS + 1,
      chainId,
      tokenId,
      chainId,
      unsafeTokenId,
    );
  native.exec(`
    WITH RECURSIVE tokens(id) AS (
      VALUES (1) UNION ALL SELECT id + 1 FROM tokens WHERE id < 4998
    )
    INSERT INTO asset_price_observations
      (chain_id, asset_id, kind, entry_phase, retrieved_at)
    SELECT 'eip155:8453', printf('eip155:8453/erc20:0x%040x', id),
           'erc20', 'missing', 9223372036854775807
    FROM tokens;
  `);

  const reservation = await reserveAssetPriceObservationTime(database);
  assert.equal(reservation.observedAtMs, 5_001);
  const read = () =>
    readCachedAssetPortfolioPrices(database, chainId, [
      assetId,
      tokenId,
      unsafeTokenId,
    ]);
  assert.deepEqual(
    (await read())?.chains[0]?.assets.map(({ phase }) => phase),
    ["unavailable", "observed", "unavailable"],
  );
  const price = priceChain(
    chainId,
    reservation.observedAtMs,
    nativePrice(chainId),
  );
  await saveAssetPriceObservations(
    database,
    priceSnapshot(reservation.observedAtMs, price),
    "all",
    { localTime: reservation.localTime, defer: false },
  );
  const recovered = (await read())?.chains[0];
  assert.deepEqual(recovered?.nativeQuote, price.assets[0]);
  assert.equal(recovered?.assets[1]?.phase, "observed");
});

test("repeated provisional quotes leave room for other assets during clock recovery", async (context) => {
  context.mock.timers.enable({ apis: ["Date"], now: 1_000 });
  const { database } = await openDatabase(context);
  const ethereum = "eip155:1";
  const base = "eip155:8453";

  let seedAvailable = false;
  const readFirst = database.getFirstAsync.bind(database);
  context.mock.method(database, "getFirstAsync", async (sql: string) => {
    if (!seedAvailable && sql.includes("MAX(retrieved_at)")) {
      throw new Error("Temporary clock seed failure");
    }
    return readFirst(sql);
  });
  const save = async (
    chainId: Eip155ChainId,
    entries: readonly ObservedAssetPrice["entry"][],
  ) => {
    const { observedAtMs, localTime } =
      await reserveAssetPriceObservationTime(database);
    await saveAssetPriceObservations(
      database,
      priceSnapshot(
        observedAtMs,
        priceChain(chainId, observedAtMs, ...entries),
      ),
      "all",
      { localTime, defer: true },
    );
  };

  const ethereumMiss = nativePrice(ethereum);
  await save(ethereum, [ethereumMiss]);
  const baseTokenIds = Array.from(
    { length: 32 },
    (_, index) =>
      `${base}/erc20:0x${(index + 1).toString(16).padStart(40, "0")}`,
  );
  for (let refresh = 0; refresh < 160; refresh += 1) {
    await save(
      base,
      baseTokenIds.map((assetId) => ({
        assetId,
        kind: "erc20",
        phase: "priced",
        currentUsdMicrodollars: 2_000_000n + BigInt(refresh),
        previousUsdMicrodollars: null,
      })),
    );
  }

  seedAvailable = true;
  const refreshed = await readCachedAssetPortfolioPrices(
    database,
    base,
    baseTokenIds,
  );
  const quote = refreshed?.chains[0]?.assets[0];
  assert.ok(quote?.phase === "observed" && quote.entry.phase === "priced");
  assert.equal(quote.entry.currentUsdMicrodollars, 2_000_159n);
  const recovered = await readCachedAssetPortfolioPrices(database, ethereum, [
    ethereumMiss.assetId,
  ]);
  assert.deepEqual(recovered?.chains[0]?.nativeQuote?.entry, ethereumMiss);
});

test("covered catalog zero retires persisted balance while failed coverage preserves it", async () => {
  const native = new DatabaseSync(":memory:");
  const database = adapter(native);
  await migratePublicDatabase(database);
  const account = createWatchOnlyAccount(
    "0x0000000000000000000000000000000000000001",
  );
  await saveWatchOnlyAccount(database, account);
  const authority = await readAssetPortfolioAuthority(database);
  const catalog = authority.catalog[0];
  assert.ok(catalog);
  const nativeSnapshot = createNativeBalanceSnapshot({
    address: account.address,
    chainId: authority.chain.id,
    quantity: "0x1",
    currencySymbol: authority.chain.nativeCurrency.symbol,
    currencyDecimals: authority.chain.nativeCurrency.decimals,
    block: "0x10",
    retrievedAtMs: 100,
  });
  const base = Object.freeze({
    account,
    chain: authority.chain,
    nativeBalance: Object.freeze({
      phase: "ready" as const,
      snapshot: Object.freeze({
        balance: nativeSnapshot,
        anchor: Object.freeze({
          number: 16n,
          hash: `0x${"11".repeat(32)}` as `0x${string}`,
        }),
      }),
    }),
    refreshedAtMs: 100,
  });
  await saveAssetBalanceObservations(database, {
    ...base,
    balanceCoverage: {
      native: true,
      scheduledAssetIds: [catalog.definition.assetId],
      assetIds: [catalog.definition.assetId],
    },
    tokens: [
      Object.freeze({
        catalog,
        balance: Object.freeze({
          phase: "ready" as const,
          snapshot: createErc20BalanceSnapshot({
            definition: catalog.definition,
            accountAddress: account.address,
            baseUnits: 7n,
            anchor: {
              number: 16n,
              hash: `0x${"11".repeat(32)}` as `0x${string}`,
            },
            retrievedAtMs: 100,
          }),
        }),
      }),
    ],
  });

  await saveAssetBalanceObservations(database, {
    ...base,
    balanceCoverage: {
      native: true,
      scheduledAssetIds: [catalog.definition.assetId],
      assetIds: [],
    },
    tokens: [],
  });
  assert.equal(
    (await readCachedAssetPortfolio(database, authority))?.tokens.length,
    1,
  );

  const changedChain = createEvmChain({
    ...authority.chain,
    rpcEndpoints: [
      { id: "changed", url: "https://changed.example/", enabled: true },
    ],
  });
  await saveAssetBalanceObservations(database, {
    ...base,
    chain: changedChain,
    balanceCoverage: {
      native: true,
      scheduledAssetIds: [catalog.definition.assetId],
      assetIds: [catalog.definition.assetId],
    },
    tokens: [],
  });
  assert.equal(
    (await readCachedAssetPortfolio(database, authority))?.tokens.length,
    1,
  );

  await saveAssetBalanceObservations(database, {
    ...base,
    balanceCoverage: {
      native: true,
      scheduledAssetIds: [catalog.definition.assetId],
      assetIds: [catalog.definition.assetId],
    },
    tokens: [],
  });
  assert.equal(
    (await readCachedAssetPortfolio(database, authority))?.tokens.length,
    0,
  );
  assert.equal(
    native
      .prepare(
        "SELECT count(*) AS count FROM asset_balance_observations WHERE asset_id = ?",
      )
      .get(catalog.definition.assetId)?.count,
    0,
  );
  native.close();
});
