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
  batchedAssetPortfolioPriceIdentity,
  batchedAssetPortfolioRequestedAssetIds,
  BatchedAssetPortfolioPricesError,
  createBatchedAssetPortfolioPricesReader,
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
) {
  return createAssetPortfolioPriceObservation({
    chainId: selectedChain.id,
    observedAtMs: NOW,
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
    assert.equal(tokenOnlyResult.chains[0]?.nativeEntry?.phase, "priced");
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
    const pending = createBatchedAssetPortfolioPricesReader(
      async (selectedChain, tokens) => {
        if (tokens.length === 1) await gate;
        return observation(selectedChain, tokens);
      },
    )([selected], {
      nowMs: () => NOW,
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
    release?.();
    assert.equal((await pending).coverage, "complete");
  });

  test("round-robins chains and isolates one failed middle batch", async () => {
    const first = portfolio(
      chain(0),
      Array.from({ length: 33 }, () => 1n),
      1,
    );
    const second = portfolio(chain(1), [1n], 100);
    const calls: string[] = [];
    let firstBatch = 0;
    const result = await createBatchedAssetPortfolioPricesReader(
      async (selectedChain, tokens) => {
        calls.push(`${selectedChain.id}:${tokens.length}`);
        if (selectedChain.id === first.chain.id) {
          firstBatch += 1;
          if (firstBatch === 2) throw new Error("offline");
        }
        return observation(selectedChain, tokens);
      },
    )([first, second], { nowMs: () => NOW });

    assert.deepEqual(calls, [
      `${first.chain.id}:16`,
      `${second.chain.id}:1`,
      `${first.chain.id}:16`,
      `${first.chain.id}:1`,
    ]);
    assert.equal(result.coverage, "partial");
    assert.equal(result.chains[0]?.completedBatches, 2);
    assert.equal(result.chains[0]?.failedBatches, 1);
    assert.deepEqual(
      result.chains[0]?.assets.slice(16, 32).map((asset) => asset.phase),
      Array.from({ length: 16 }, () => "unavailable"),
    );
    assert.equal(result.chains[1]?.assets[0]?.phase, "observed");
  });

  test("identity is account-free and stable across positive amount changes", () => {
    const selectedChain = chain(0);
    const first = portfolio(selectedChain, [1n, 0n], 1, 1n);
    const second = portfolio(selectedChain, [999n, 0n], 1, 2n);
    assert.equal(
      batchedAssetPortfolioPriceIdentity([first]),
      batchedAssetPortfolioPriceIdentity([second]),
    );
    const identity = batchedAssetPortfolioPriceIdentity([first]);
    assert.ok(identity);
    assert.equal(identity.includes(ACCOUNT), false);
    assert.deepEqual(batchedAssetPortfolioRequestedAssetIds([first]), [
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
      result.chains.every(({ nativeEntry }) => nativeEntry?.phase === "priced"),
    );
    assert.ok(
      result.chains.some(
        ({ nativeEntry }) =>
          nativeEntry?.phase === "priced" &&
          nativeEntry.previousUsdMicrodollars === 1_500_000_000n,
      ),
    );
  });
});
