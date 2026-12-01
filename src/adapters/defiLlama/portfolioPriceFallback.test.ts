import assert from "node:assert/strict";
import { test } from "node:test";

import { createUnverifiedErc20AssetDefinition } from "../../domain/asset";
import { createEvmChain, DEFAULT_EVM_CHAINS } from "../../domain/chain";
import { createGeckoTerminalPriceReader } from "../geckoTerminal/assetPortfolioPrice";
import { readAssetPortfolioPrices } from "./assetPortfolioPrice";

const contract = "0x2222222222222222222222222222222222222222";
const missing = "0x3333333333333333333333333333333333333333";

function token(chainId: string, contractAddress = contract) {
  return createUnverifiedErc20AssetDefinition({
    chainId,
    contractAddress,
    name: "Local token",
    symbol: "LOCAL",
    decimals: 18,
  });
}

function chain(id: string) {
  return createEvmChain({
    ...DEFAULT_EVM_CHAINS.find((entry) => entry.id === id)!,
    enabled: true,
  });
}

function pool(
  network: string,
  address: string,
  tokenAddress: string,
  reserve: number,
  price: string,
) {
  return {
    id: `${network}_${address}`,
    attributes: {
      address,
      reserve_in_usd: reserve,
      volume_usd: { h24: "2200.19" },
      transactions: { h24: { buys: 0, sells: 1 } },
      quote_token_price_usd: price,
      base_token_price_usd: "8000",
    },
    relationships: {
      quote_token: { data: { id: `${network}_${tokenAddress}` } },
    },
  };
}

test("uses observed native and contract identifiers for BSC and Avalanche with primary quote precedence", async () => {
  for (const [id, native, prefix] of [
    ["eip155:56", "binancecoin", "bsc"],
    ["eip155:43114", "avalanche-2", "avax"],
  ] as const) {
    const admitted = token(id);
    const nativeKey = `coingecko:${native}`;
    const tokenKey = `${prefix}:${contract}`;
    const calls: string[] = [];
    const prices = await readAssetPortfolioPrices(chain(id), [admitted], {
      fetch: async (url) => {
        calls.push(String(url));
        return Response.json({
          coins: { [nativeKey]: { price: 5 }, [tokenKey]: { price: 2 } },
        });
      },
    });
    assert.equal(calls.length, 2);
    for (const url of calls) {
      assert.ok(url.startsWith("https://coins.llama.fi/"));
      assert.ok(url.endsWith(`/${nativeKey},${tokenKey}`));
    }
    assert.equal(prices.source, "defillama");
    assert.deepEqual(prices.entries[1], {
      assetId: admitted.assetId,
      kind: "erc20",
      phase: "priced",
      currentUsdMicrodollars: 2_000_000n,
      previousUsdMicrodollars: 2_000_000n,
    });
  }
});

test("publishes Robinhood native ETH first, then a current-only unverified quote from the deepest eligible pool", async () => {
  const id = "eip155:4663";
  const admitted = token(id);
  const called: string[] = [];
  let enrich: (() => ReturnType<typeof readAssetPortfolioPrices>) | undefined;
  const current = await readAssetPortfolioPrices(chain(id), [admitted], {
    fetch: async (input) => {
      const url = String(input);
      called.push(url);
      if (url.startsWith("https://coins.llama.fi/")) {
        assert.match(url, /\/coingecko:ethereum$/u);
        return Response.json({
          coins: { "coingecko:ethereum": { price: 3500 } },
        });
      }
      assert.equal(
        url,
        `https://api.geckoterminal.com/api/v2/networks/robinhood/tokens/${contract}/pools?page=1`,
      );
      return Response.json({
        data: [
          pool("robinhood", `0x${"1".repeat(40)}`, contract, 9_999, "100"),
          pool("robinhood", `0x${"2".repeat(40)}`, contract, 19_000, "12.5"),
          pool("robinhood", `0x${"3".repeat(64)}`, contract, 21_000, "13.75"),
          pool("robinhood", `0x${"4".repeat(40)}`, missing, 50_000, "100"),
        ],
      });
    },
    deferHistory(load) {
      enrich = load;
    },
  });
  assert.equal(called.length, 1);
  assert.deepEqual(
    current.entries.map((entry) => entry.phase),
    ["priced", "missing"],
  );
  assert.ok(enrich);
  const enriched = await enrich();
  assert.equal(called.length, 3);
  assert.equal(enriched.source, "defillama-and-geckoterminal");
  assert.equal(enriched.trust, "third-party-unverified");
  assert.deepEqual(enriched.entries[1], {
    assetId: admitted.assetId,
    kind: "erc20",
    phase: "priced",
    source: "geckoterminal",
    currentUsdMicrodollars: 13_750_000n,
    previousUsdMicrodollars: null,
  });
});

test("fallback applies shared Retry-After and returns promptly when an in-flight fetch ignores abort", async () => {
  let clock = 30_000;
  const read = createGeckoTerminalPriceReader(() => clock);
  let requests = 0;
  const rateLimited = async () => {
    requests += 1;
    return new Response(null, {
      status: 429,
      headers: { "retry-after": "120" },
    });
  };
  await read("bsc", [contract, missing], undefined, rateLimited);
  clock += 119_000;
  await read("avax", [missing], undefined, rateLimited);
  assert.equal(requests, 1);
  clock += 1_000;
  const controller = new AbortController();
  const readPending = read("bsc", [contract], controller.signal, async () => {
    requests += 1;
    controller.abort();
    return new Promise(() => {});
  });
  assert.deepEqual(await readPending, new Map());
  assert.equal(requests, 2);
});

test("fills only a missing token quote on a DefiLlama-supported network", async () => {
  const id = "eip155:56";
  const primary = token(id);
  const omitted = token(id, missing);
  const pools: string[] = [];
  const prices = await readAssetPortfolioPrices(chain(id), [primary, omitted], {
    fetch: async (input) => {
      const url = String(input);
      if (url.startsWith("https://coins.llama.fi/")) {
        return Response.json({
          coins: {
            "coingecko:binancecoin": { price: 280 },
            [`bsc:${contract}`]: { price: 3 },
          },
        });
      }
      pools.push(url);
      return Response.json({
        data: [pool("bsc", `0x${"5".repeat(40)}`, missing, 40_000, "2.50")],
      });
    },
  });
  assert.deepEqual(pools, [
    `https://api.geckoterminal.com/api/v2/networks/bsc/tokens/${missing}/pools?page=1`,
  ]);
  const [native, quoted, fallback] = prices.entries;
  assert.equal(
    native?.phase === "priced" && native.currentUsdMicrodollars,
    280_000_000n,
  );
  assert.equal(
    quoted?.phase === "priced" && quoted.previousUsdMicrodollars,
    3_000_000n,
  );
  assert.equal(
    fallback?.phase === "priced" && fallback.source,
    "geckoterminal",
  );
});
