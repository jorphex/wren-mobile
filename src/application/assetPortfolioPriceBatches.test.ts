import assert from "node:assert/strict";
import { setImmediate, setTimeout as delay } from "node:timers/promises";
import { describe, test } from "node:test";

import { getAddress, toBeHex } from "ethers";

import { readAssetPortfolioPrices } from "../adapters/defiLlama/assetPortfolioPrice";
import { computeRpcConfigFingerprint } from "../adapters/rpc/router";
import type { StoredCustomErc20Definition } from "../adapters/sqlite/customErc20Definitions";
import type { Erc20AssetDefinition } from "../domain/asset";
import { createUnverifiedErc20AssetDefinition } from "../domain/asset";
import { createAssetPortfolioPriceObservation } from "../domain/assetPortfolioPrice";
import { createCustomErc20MetadataObservation } from "../domain/customErc20Metadata";
import { createEvmChain, DEFAULT_EVM_CHAINS } from "../domain/chain";
import type { EvmChainConfig } from "../domain/chain";
import {
  ASSET_PRICE_BATCH_DEADLINE_MS,
  assetPortfolioPriceRefreshDelay,
  BatchedAssetPortfolioPricesError,
  createBatchedAssetPortfolioPricesReader,
  describeAssetPortfolioPriceRequest,
  retainUnresolvedPriceQuotes,
  type BatchedAssetPortfolioPriceSnapshot,
  type PriceableAssetPortfolio,
} from "./assetPortfolioPriceBatches";

const NOW = 1_787_116_000_000;
const HASH = `0x${"ab".repeat(32)}` as const;
const ACCOUNT = getAddress("0x1111111111111111111111111111111111111111");
const unavailable = Object.freeze({ phase: "unavailable" } as const);

function chain(index: number): EvmChainConfig {
  return createEvmChain({ ...DEFAULT_EVM_CHAINS[index]!, enabled: true });
}

function storedRecord(
  selectedChain: EvmChainConfig,
  index: number,
): StoredCustomErc20Definition {
  const definition = createUnverifiedErc20AssetDefinition({
    chainId: selectedChain.id,
    contractAddress: getAddress(toBeHex(index, 20)),
    name: `Token ${index}`,
    symbol: `T${index}`,
    decimals: 18,
  });
  return Object.freeze({
    observation: createCustomErc20MetadataObservation({
      definition,
      totalSupplyBaseUnits: 1n,
      configFingerprint: computeRpcConfigFingerprint({
        chainId: selectedChain.id,
        endpoints: selectedChain.rpcEndpoints,
      }),
      anchor: { number: 1n, hash: HASH },
      observedAtMs: NOW,
    }),
    userAcceptedAtMs: NOW,
    createdAtMs: NOW,
    updatedAtMs: NOW,
  });
}

function portfolio(
  selectedChain: EvmChainConfig,
  amounts: readonly (bigint | undefined)[],
  offset = 1,
  nativeAmount?: bigint,
): PriceableAssetPortfolio {
  const tokens = amounts.map((amount, index) => {
    const record = storedRecord(selectedChain, offset + index);
    return Object.freeze({
      record,
      balance:
        amount === undefined
          ? unavailable
          : Object.freeze({
              phase: "ready" as const,
              snapshot: Object.freeze({
                definition: record.observation.definition,
                accountAddress: ACCOUNT,
                baseUnits: amount,
                anchor: Object.freeze({ number: 1n, hash: HASH }),
                retrievedAtMs: NOW,
              }),
            }),
    });
  });
  return Object.freeze({
    chain: selectedChain,
    nativeBalance:
      nativeAmount === undefined
        ? unavailable
        : Object.freeze({
            phase: "ready" as const,
            snapshot: Object.freeze({
              balance: Object.freeze({
                address: ACCOUNT,
                chainId: selectedChain.id,
                baseUnits: nativeAmount,
                currencySymbol: selectedChain.nativeCurrency.symbol,
                currencyDecimals: selectedChain.nativeCurrency.decimals,
                block: Object.freeze({ kind: "number" as const, number: 1n }),
                retrievedAtMs: NOW,
              }),
              anchor: Object.freeze({ number: 1n, hash: HASH }),
            }),
          }),
    tokens: Object.freeze(tokens),
  });
}

function observation(
  selectedChain: EvmChainConfig,
  tokens: readonly Erc20AssetDefinition[],
  observedAtMs = NOW,
) {
  return createAssetPortfolioPriceObservation({
    chainId: selectedChain.id,
    observedAtMs,
    entries: [
      {
        assetId: `${selectedChain.id}/native`,
        kind: "native",
        phase: "priced",
        currentUsdMicrodollars: 2_000_000_000n,
        previousUsdMicrodollars: 1_900_000_000n,
      },
      ...tokens.map((token) => ({
        assetId: token.assetId,
        kind: "erc20" as const,
        phase: "priced" as const,
        currentUsdMicrodollars: 1_000_000n,
        previousUsdMicrodollars: 990_000n,
      })),
    ],
  });
}

function poolResponse(url: URL): Response {
  const path = url.pathname.split("/");
  const network = path[4]!;
  const bulk = path.at(-2) === "multi";
  const addresses = bulk ? path.at(-1)!.split(",") : [path.at(-2)!];
  const pools = addresses.map((address, index) => {
    const id = getAddress(toBeHex(index + 100, 20)).toLowerCase();
    return {
      id: `${network}_${id}`,
      type: "pool",
      attributes: {
        address: id,
        reserve_in_usd: "40000",
        volume_usd: { h24: "2000" },
        transactions: { h24: { buys: 1 } },
        base_token_price_usd: "2.5",
      },
      relationships: { base_token: { data: { id: `${network}_${address}` } } },
    };
  });
  if (!bulk) return Response.json({ data: pools });
  return Response.json({
    data: addresses.map((address, index) => ({
      id: `${network}_${address}`,
      type: "token",
      relationships: {
        top_pools: { data: [{ id: pools[index]!.id, type: "pool" }] },
      },
    })),
    included: pools,
  });
}

describe("batched asset portfolio prices", () => {
  test("prices 33 holdings in strict 16-token batches with one clock and bounded concurrency", async () => {
    const selected = portfolio(
      chain(0),
      Array.from({ length: 33 }, () => 1n),
    );
    const calls: readonly string[][] = [];
    const mutableCalls = calls as string[][];
    let active = 0;
    let maximum = 0;
    let clocks = 0;
    const read = createBatchedAssetPortfolioPricesReader(
      async (selectedChain, tokens, options) => {
        mutableCalls.push(tokens.map((token) => token.assetId));
        assert.equal(options.nowMs(), NOW);
        active += 1;
        maximum = Math.max(maximum, active);
        await setImmediate();
        active -= 1;
        return observation(selectedChain, tokens);
      },
    );

    const result = await read([selected], {
      nowMs: () => {
        clocks += 1;
        return NOW;
      },
    });

    assert.deepEqual(
      mutableCalls.map((call) => call.length),
      [16, 16, 1],
    );
    assert.equal(clocks, 1);
    assert.equal(maximum, 2);
    assert.equal(result.coverage, "complete");
    assert.equal(result.chains[0]?.assets.length, 33);
    assert.equal(result.chains[0]?.completedBatches, 3);
  });

  test("excludes zero and unknown token balances and quotes native assets at zero balance", async () => {
    const selected = portfolio(chain(0), [0n, undefined, 2n], 1, 3n);
    const calls: number[] = [];
    const result = await createBatchedAssetPortfolioPricesReader(
      async (selectedChain, tokens) => {
        calls.push(tokens.length);
        return observation(selectedChain, tokens);
      },
    )([selected], { nowMs: () => NOW });

    assert.deepEqual(calls, [1]);
    assert.deepEqual(
      result.chains[0]?.assets.map((asset) => asset.assetId),
      [
        `${selected.chain.id}/native`,
        selected.tokens[2]?.record?.observation.definition.assetId,
      ],
    );

    const nativeOnly = portfolio(chain(0), [0n], 10, 0n);
    const nativeCalls: number[] = [];
    await createBatchedAssetPortfolioPricesReader(
      async (selectedChain, tokens) => {
        nativeCalls.push(tokens.length);
        return observation(selectedChain, tokens);
      },
    )([nativeOnly], { nowMs: () => NOW });
    assert.deepEqual(nativeCalls, [0]);

    const tokenOnly = portfolio(chain(0), [2n], 20, 0n);
    const tokenOnlyResult = await createBatchedAssetPortfolioPricesReader(
      async (selectedChain, tokens) => observation(selectedChain, tokens),
    )([tokenOnly], { nowMs: () => NOW });
    assert.equal(tokenOnlyResult.chains[0]?.assets.length, 2);
    assert.equal(tokenOnlyResult.chains[0]?.nativeQuote?.entry.phase, "priced");
  });

  test("progress leaves only unsettled batches loading", async () => {
    const selected = portfolio(
      chain(0),
      Array.from({ length: 17 }, () => 1n),
    );
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const progress: BatchedAssetPortfolioPriceSnapshot[] = [];
    let refreshing = false;
    const read = createBatchedAssetPortfolioPricesReader(
      async (selectedChain, tokens, options) => {
        if (refreshing && tokens.length === 1) await gate;
        return observation(selectedChain, tokens, options.nowMs());
      },
    );
    const before = await read([selected], { nowMs: () => NOW });
    refreshing = true;
    const pending = read([selected], {
      nowMs: () => NOW + 1,
      onProgress: (snapshot) => progress.push(snapshot),
    });
    await setImmediate();
    const first = progress[0];
    assert.ok(first);
    assert.equal(first.coverage, "loading");
    assert.equal(
      first.chains[0]?.assets.filter((asset) => asset.phase === "pending")
        .length,
      1,
    );
    assert.equal(
      first.chains[0]?.assets.filter((asset) => asset.phase === "observed")
        .length,
      16,
    );
    assert.deepEqual(
      retainUnresolvedPriceQuotes(first.chains, before.chains)[0]?.assets.map(
        (asset) => asset.phase === "observed" && asset.observedAtMs,
      ),
      [...Array<number>(16).fill(NOW + 1), NOW],
    );
    release?.();
    assert.equal((await pending).coverage, "complete");
  });

  test("keeps quotes on a pending network until its current result replaces them", async () => {
    const first = portfolio(chain(0), [1n]);
    const second = portfolio(chain(1), [1n], 100);
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let refreshing = false;
    const progress: BatchedAssetPortfolioPriceSnapshot[] = [];
    const read = createBatchedAssetPortfolioPricesReader(
      async (selected, tokens) => {
        const result = observation(selected, tokens);
        if (!refreshing || selected.id !== second.chain.id) return result;
        await gate;
        return createAssetPortfolioPriceObservation({
          chainId: result.chainId,
          observedAtMs: NOW,
          entries: result.entries.map(({ assetId, kind }) => ({
            assetId,
            kind,
            phase: "missing",
          })),
        });
      },
    );
    const before = await read([first, second], { nowMs: () => NOW });
    refreshing = true;
    const pending = read([first, second], {
      nowMs: () => NOW,
      onProgress: (snapshot) => progress.push(snapshot),
    });
    await setImmediate();
    const secondChain = (
      chains: BatchedAssetPortfolioPriceSnapshot["chains"],
    ) => chains.find(({ chainId }) => chainId === second.chain.id);
    try {
      const update = progress[0];
      assert.ok(update);
      assert.equal(secondChain(update.chains)?.assets[0]?.phase, "pending");
      const retained = retainUnresolvedPriceQuotes(
        update.chains,
        before.chains,
      );
      assert.deepEqual(
        secondChain(retained)?.assets,
        secondChain(before.chains)?.assets,
      );
      assert.deepEqual(
        secondChain(retained)?.nativeQuote,
        secondChain(before.chains)?.nativeQuote,
      );
    } finally {
      release?.();
    }
    const final = await pending;
    assert.equal(
      retainUnresolvedPriceQuotes(final.chains, before.chains),
      final.chains,
    );
    assert.equal(
      secondChain(final.chains)?.nativeQuote?.entry.phase,
      "missing",
    );
    const asset = secondChain(final.chains)?.assets[0];
    assert.equal(asset?.phase === "observed" && asset.entry.phase, "missing");
  });

  test("publishes later token prices while waiting to select one native quote", async () => {
    const selected = portfolio(chain(0), Array<bigint>(17).fill(1n), 1, 1n);
    for (const phase of ["priced", "missing", "unobserved"] as const) {
      const gate = Promise.withResolvers<void>();
      const progress: BatchedAssetPortfolioPriceSnapshot[] = [];
      const read = createBatchedAssetPortfolioPricesReader(
        async (selectedChain, tokens) => {
          const result = observation(selectedChain, tokens);
          if (tokens.length === 1) return result;
          await gate.promise;
          const [native, ...assets] = result.entries;
          assert.equal(native?.phase, "priced");
          return createAssetPortfolioPriceObservation({
            chainId: selectedChain.id,
            observedAtMs: NOW,
            entries: [
              phase === "priced"
                ? { ...native, currentUsdMicrodollars: 2_500_000_000n }
                : { assetId: native.assetId, kind: "native", phase },
              ...assets,
            ],
          });
        },
      );
      const pending = read([selected], {
        nowMs: () => NOW,
        onProgress: (snapshot) => progress.push(snapshot),
      });
      try {
        await setImmediate();
        const early = progress[0]?.chains[0];
        assert.ok(early);
        assert.equal(early.nativeQuote, undefined);
        assert.equal(early.assets[0]?.phase, "pending");
        assert.equal(early.assets.at(-1)?.phase, "observed");
      } finally {
        gate.resolve();
      }

      const final = (await pending).chains[0];
      const nativeQuote = final?.nativeQuote;
      assert.ok(nativeQuote);
      assert.equal(final?.assets[0], nativeQuote);
      if (phase === "missing") {
        assert.equal(nativeQuote.entry.phase, "missing");
      } else {
        assert.equal(nativeQuote.entry.phase, "priced");
        assert.equal(
          nativeQuote.entry.currentUsdMicrodollars,
          phase === "priced" ? 2_500_000_000n : 2_000_000_000n,
        );
      }
    }
  });

  test("the all-network reader revisits deferred quotes before cached quotes expire", async (context) => {
    context.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
    context.mock.method(performance, "now", () => Date.now());
    const ids = new Set(
      ["1", "10", "56", "137", "4663", "8453", "42161", "43114"].map(
        (id) => `eip155:${id}`,
      ),
    );
    const selected = DEFAULT_EVM_CHAINS.filter(({ id }) => ids.has(id)).map(
      (config, index) => ({
        ...portfolio(
          createEvmChain({ ...config, enabled: true }),
          [1n, 1n],
          4_000 + index * 10,
        ),
        balanceCoverage: { native: false, scheduledAssetIds: [], assetIds: [] },
      }),
    );
    assert.equal(selected.length, 8);
    const requests: number[] = [];
    const read = createBatchedAssetPortfolioPricesReader(
      (selectedChain, tokens, options) =>
        readAssetPortfolioPrices(selectedChain, tokens, {
          ...options,
          fetch: async (input) => {
            const url = new URL(String(input));
            if (url.hostname === "coins.llama.fi") {
              const native = url.pathname.split("/").at(-1)!.split(",")[0]!;
              return Response.json({ coins: { [native]: { price: 1000 } } });
            }
            requests.push(Date.now());
            return poolResponse(url);
          },
        }),
    );
    const coverage: number[] = [];
    for (let iteration = 0; iteration < 6; iteration++) {
      let completed = false;
      const pending = read(selected).finally(() => {
        completed = true;
      });
      for (let tick = 0; !completed && tick < 65; tick++) {
        await setImmediate();
        if (!completed) context.mock.timers.tick(500);
      }
      assert.equal(completed, true);
      const snapshot = await pending;
      coverage.push(
        snapshot.chains.filter(({ assets }) =>
          assets.every(
            (asset) =>
              asset.phase === "observed" && asset.entry.phase === "priced",
          ),
        ).length,
      );
      if (iteration < 3)
        assert.equal(
          assetPortfolioPriceRefreshDelay(snapshot),
          (iteration < 2 ? 1 : 5) * 60_000,
        );
      context.mock.timers.tick(assetPortfolioPriceRefreshDelay(snapshot));
    }
    assert.deepEqual(coverage, [5, 7, 8, 8, 8, 8]);
    assert.ok(
      requests.every((at, i) => i === 0 || at - requests[i - 1]! >= 6_500),
    );
  });

  test("drops a pool quote that expires while history is pending", async (context) => {
    context.mock.timers.enable({
      apis: ["Date", "setTimeout"],
      now: NOW + 3_600_000,
    });
    context.mock.method(performance, "now", () => Date.now());
    const selected = portfolio(chain(0), [1n], 8_000);
    let stallHistory = false;
    const read = createBatchedAssetPortfolioPricesReader(
      (selectedChain, tokens, options) =>
        readAssetPortfolioPrices(selectedChain, tokens, {
          ...options,
          fetch: async (input, init) => {
            const url = new URL(String(input));
            if (url.hostname === "coins.llama.fi") {
              if (stallHistory && url.pathname.includes("/historical/"))
                return new Promise((_, reject) => {
                  init?.signal?.addEventListener(
                    "abort",
                    () => reject(new Error("cancelled")),
                    { once: true },
                  );
                });
              return Response.json({
                coins: { "coingecko:ethereum": { price: 1000 } },
              });
            }
            return stallHistory
              ? new Response(null, { status: 503 })
              : poolResponse(url);
          },
        }),
    );
    const token = (snapshot: BatchedAssetPortfolioPriceSnapshot) =>
      snapshot.chains[0]?.assets[0];
    const before = token(await read([selected]));
    assert.equal(before?.phase === "observed" && before.entry.phase, "priced");
    stallHistory = true;
    context.mock.timers.tick(599_000);
    const pending = read([selected]);
    await setImmediate();
    context.mock.timers.tick(10_000);
    const expired = token(await pending);
    assert.equal(expired?.phase, "unavailable");
  });

  test("keeps a confirmed miss if fallback evidence expires during history", async (context) => {
    context.mock.timers.enable({
      apis: ["Date"],
      now: NOW + 7_200_000,
    });
    context.mock.method(performance, "now", () => Date.now());
    const selected = portfolio(chain(0), [1n], 8_001);
    let holdHistory = false;
    let poolRequests = 0;
    const read = createBatchedAssetPortfolioPricesReader(
      (selectedChain, tokens, options) =>
        readAssetPortfolioPrices(selectedChain, tokens, {
          ...options,
          fetch: async (input) => {
            const url = new URL(String(input));
            if (url.hostname !== "coins.llama.fi") {
              poolRequests += 1;
              return Response.json({ data: [] });
            }
            if (holdHistory && url.pathname.startsWith("/prices/historical/")) {
              await setImmediate();
              context.mock.timers.tick(2);
            }
            return Response.json({
              coins: { "coingecko:ethereum": { price: 1000 } },
            });
          },
        }),
    );
    const token = (snapshot: BatchedAssetPortfolioPriceSnapshot) =>
      snapshot.chains[0]?.assets[0];
    const initial = token(await read([selected]));
    assert.ok(
      initial?.phase === "observed" && initial.entry.phase === "missing",
    );
    context.mock.timers.tick(5 * 60_000 - 1);
    holdHistory = true;
    const progress: BatchedAssetPortfolioPriceSnapshot[] = [];
    const result = await read([selected], {
      onProgress: (snapshot) => progress.push(snapshot),
    });
    assert.equal(poolRequests, 1);
    const expected = {
      ...initial,
      observedAtMs: initial.observedAtMs + 5 * 60_000 - 1,
    };
    assert.deepEqual(token(progress[0]!), expected);
    assert.deepEqual(token(result), expected);
    assert.equal(result.coverage, "complete");
  });

  test("round-robins chains with bounded concurrency and isolates failed batches and networks", async () => {
    const first = portfolio(
      chain(0),
      Array.from({ length: 33 }, () => 1n),
      1,
    );
    const second = portfolio(chain(1), [1n], 100);
    const offline = portfolio(chain(4), [1n], 200);
    const calls: string[] = [];
    let firstBatch = 0;
    let active = 0;
    let maximum = 0;
    const result = await createBatchedAssetPortfolioPricesReader(
      async (selectedChain, tokens) => {
        calls.push(`${selectedChain.id}:${tokens.length}`);
        active += 1;
        maximum = Math.max(maximum, active);
        await setImmediate();
        active -= 1;
        if (selectedChain.id === offline.chain.id) throw new Error("offline");
        if (selectedChain.id === first.chain.id) {
          firstBatch += 1;
          if (firstBatch === 2) throw new Error("offline");
        }
        return observation(selectedChain, tokens);
      },
    )([first, second, offline], { nowMs: () => NOW });

    assert.deepEqual(calls, [
      `${first.chain.id}:16`,
      `${offline.chain.id}:1`,
      `${second.chain.id}:1`,
      `${first.chain.id}:16`,
      `${first.chain.id}:1`,
    ]);
    assert.equal(maximum, 2);
    assert.equal(result.coverage, "partial");
    assert.equal(result.chains[0]?.completedBatches, 2);
    assert.equal(result.chains[0]?.failedBatches, 1);
    assert.deepEqual(
      result.chains[0]?.assets.slice(16, 32).map((asset) => asset.phase),
      Array.from({ length: 16 }, () => "unavailable"),
    );
    assert.equal(result.chains[1]?.failedBatches, 1);
    assert.equal(result.chains[1]?.assets[0]?.phase, "unavailable");
    assert.equal(result.chains[2]?.assets[0]?.phase, "observed");
  });

  test("identity is account-free and stable across positive amount changes", () => {
    const selectedChain = chain(0);
    const first = portfolio(selectedChain, [1n, 0n], 1, 1n);
    const second = portfolio(selectedChain, [999n, 0n], 1, 2n);
    const { identity, requestedAssetIds } = describeAssetPortfolioPriceRequest([
      first,
    ]);
    assert.equal(
      identity,
      describeAssetPortfolioPriceRequest([second]).identity,
    );
    assert.ok(identity);
    assert.equal(identity.includes(ACCOUNT), false);
    assert.deepEqual(requestedAssetIds, [
      `${selectedChain.id}/native`,
      first.tokens[0]?.record?.observation.definition.assetId,
    ]);
  });

  test("rejects a pre-aborted caller before any provider read", async () => {
    const controller = new AbortController();
    controller.abort();
    let calls = 0;
    await assert.rejects(
      () =>
        createBatchedAssetPortfolioPricesReader(
          async (selectedChain, tokens) => {
            calls += 1;
            return observation(selectedChain, tokens);
          },
        )([portfolio(chain(0), [1n])], {
          signal: controller.signal,
          nowMs: () => NOW,
        }),
      (error: unknown) =>
        error instanceof BatchedAssetPortfolioPricesError &&
        error.code === "cancelled",
    );
    assert.equal(calls, 0);
  });

  test("settles late and unstarted current batches as unavailable at the deadline", async () => {
    let started = 0;
    const result = await createBatchedAssetPortfolioPricesReader(
      async (selectedChain, tokens) => {
        started += 1;
        await delay(10);
        return observation(selectedChain, tokens);
      },
      1,
    )([portfolio(chain(0), Array<bigint>(33).fill(1n))], { nowMs: () => NOW });
    assert.equal(started, 2);
    assert.equal(result.coverage, "unavailable");
    assert.equal(result.chains[0]?.failedBatches, 3);
    assert.ok(
      result.chains[0]?.assets.every(({ phase }) => phase === "unavailable"),
    );
  });

  test("prices every current batch before stalled history across five networks", async (context) => {
    const ids = new Set([
      "eip155:1",
      "eip155:10",
      "eip155:137",
      "eip155:42161",
      "eip155:8453",
    ]);
    const portfolios = DEFAULT_EVM_CHAINS.filter(({ id }) => ids.has(id)).map(
      (config) => {
        const count =
          config.id === "eip155:1" ? 33 : config.id === "eip155:8453" ? 17 : 0;
        return portfolio(
          createEvmChain({ ...config, enabled: true }),
          Array.from({ length: count }, () => 1n),
          1,
          count > 0 ? 1n : 0n,
        );
      },
    );
    context.mock.timers.enable({ apis: ["setTimeout"] });
    const currentResponses: string[] = [];
    const currentCountsAtHistory: number[] = [];
    const read = createBatchedAssetPortfolioPricesReader(
      (selectedChain, tokens, options) =>
        readAssetPortfolioPrices(selectedChain, tokens, {
          ...options,
          fetch: async (input, init) => {
            const path = new URL(String(input)).pathname;
            const identifiers = decodeURIComponent(
              path.split("/").at(-1)!,
            ).split(",");
            if (path.startsWith("/prices/current/")) {
              currentResponses.push(selectedChain.id);
              return Response.json({
                coins: Object.fromEntries(
                  identifiers.map((identifier) => [
                    identifier,
                    { price: 1_600 },
                  ]),
                ),
              });
            }
            currentCountsAtHistory.push(currentResponses.length);
            if (currentCountsAtHistory.length === 1) {
              return Response.json({
                coins: Object.fromEntries(
                  identifiers.map((identifier) => [
                    identifier,
                    { price: 1_500 },
                  ]),
                ),
              });
            }
            return new Promise<Response>((_, reject) =>
              init?.signal?.addEventListener(
                "abort",
                () => reject(new Error("aborted")),
                { once: true },
              ),
            );
          },
        }),
    );
    const pending = read(portfolios, { nowMs: () => NOW });
    await setImmediate();
    assert.equal(currentResponses.length, 8);
    assert.deepEqual(currentCountsAtHistory, [8, 8, 8]);
    context.mock.timers.tick(ASSET_PRICE_BATCH_DEADLINE_MS);
    const result = await pending;
    assert.equal(result.coverage, "complete");
    assert.ok(
      result.chains.every(
        ({ nativeQuote }) => nativeQuote?.entry.phase === "priced",
      ),
    );
    assert.ok(
      result.chains.some(
        ({ nativeQuote }) =>
          nativeQuote?.entry.phase === "priced" &&
          nativeQuote.entry.previousUsdMicrodollars === 1_500_000_000n,
      ),
    );
  });
});
