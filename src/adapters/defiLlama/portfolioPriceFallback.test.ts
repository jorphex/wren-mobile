import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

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

async function finishFallbackRead<T>(
  context: TestContext,
  reading: Promise<T>,
) {
  await new Promise<void>((resolve) => setImmediate(resolve));
  context.mock.timers.tick(6_500);
  await new Promise<void>((resolve) => setImmediate(resolve));
  context.mock.timers.tick(5_500);
  return reading;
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
    ["priced", "unobserved"],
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
  const nextCurrent = await readAssetPortfolioPrices(chain(id), [admitted], {
    fetch: async (input) => {
      assert.match(String(input), /^https:\/\/coins\.llama\.fi\//u);
      return Response.json({
        coins: { "coingecko:ethereum": { price: 3500 } },
      });
    },
    deferHistory: () => undefined,
  });
  assert.deepEqual(nextCurrent.entries[1], enriched.entries[1]);
});

test("fallback applies shared Retry-After and returns promptly when an in-flight fetch ignores abort", async (context) => {
  const wallTime = 1_790_000_000_000;
  context.mock.timers.enable({ apis: ["Date"], now: wallTime });
  const serverDate = new Date(wallTime).toUTCString();
  const retryDate = new Date(wallTime + 120_000).toUTCString();
  for (const [retryAfter, date, deviceTime] of [
    ["120", undefined, wallTime],
    [retryDate, undefined, wallTime],
    [retryDate, "invalid date", wallTime],
    [retryDate, serverDate, wallTime - 60 * 60_000],
  ] as const) {
    context.mock.timers.setTime(deviceTime);
    let clock = 30_000;
    const { readPrices: read } = createGeckoTerminalPriceReader(() => clock);
    let requests = 0;
    const rateLimited = async () => {
      requests += 1;
      return new Response(null, {
        status: 429,
        headers: { "retry-after": retryAfter, ...(date ? { date } : {}) },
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
  }
});

test("an inconclusive bulk lookup yields to individual lookups on later refreshes", async (context) => {
  context.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 0 });
  const { readPrices: read } = createGeckoTerminalPriceReader(() => Date.now());
  const third = `0x${"4".repeat(40)}`;
  const addresses = [contract, missing, third, `0x${"7".repeat(40)}`];
  const requests: string[] = [];
  let bulkRequests = 0;
  const transport = async (input: RequestInfo | URL) => {
    const path = new URL(String(input)).pathname;
    if (path.includes("/tokens/multi/")) {
      bulkRequests++;
      const linked = pool(
        "robinhood",
        `0x${"5".repeat(40)}`,
        contract,
        40_000,
        "2.5",
      );
      const unlinked = pool(
        "robinhood",
        `0x${"6".repeat(40)}`,
        third,
        40_000,
        "99",
      );
      return Response.json({
        data: [
          {
            id: `robinhood_${third}`,
            type: "token",
            relationships: {
              top_pools: { data: [{ id: linked.id, type: "pool" }] },
            },
          },
        ],
        included: [linked, unlinked].map((entry) => ({
          ...entry,
          type: "pool",
        })),
      });
    }
    const address = path.split("/").at(-2)!;
    requests.push(address);
    return Response.json({
      data: [pool("robinhood", `0x${"5".repeat(40)}`, address, 40_000, "2.5")],
    });
  };
  const refresh = () =>
    finishFallbackRead(
      context,
      read("robinhood", addresses, undefined, transport),
    );
  for (const expected of [1, 3, 4, 4, 4, 4]) {
    const prices = await refresh();
    assert.equal(prices.size, expected);
    assert.ok([...prices.values()].every((quote) => quote === 2_500_000n));
    context.mock.timers.tick(5 * 60_000);
  }
  assert.equal(bulkRequests, 1);
  assert.deepEqual(requests.slice(0, addresses.length), addresses);
});

test("one bulk response covers a full fallback batch throughout regular refreshes", async (context) => {
  context.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 0 });
  for (const count of [5, 16]) {
    const { readPrices: read } = createGeckoTerminalPriceReader(() =>
      Date.now(),
    );
    const addresses = Array.from(
      { length: count },
      (_, index) => `0x${(index + 1).toString(16).padStart(40, "0")}`,
    );
    let requests = 0;
    const transport = async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      requests += 1;
      assert.equal(
        url.pathname,
        `/api/v2/networks/robinhood/tokens/multi/${addresses.join(",")}`,
      );
      assert.equal(url.searchParams.get("include"), "top_pools");
      const included = addresses.map((address, index) => ({
        type: "pool",
        ...pool(
          "robinhood",
          `0x${(100 + index).toString(16).padStart(40, "0")}`,
          address,
          40_000,
          "2.5",
        ),
      }));
      return Response.json({
        data: addresses.map((address, index) => ({
          id: `robinhood_${address}`,
          type: "token",
          relationships: {
            top_pools: { data: [{ id: included[index]!.id, type: "pool" }] },
          },
        })),
        included,
      });
    };
    for (let cycle = 0; cycle < 6; cycle += 1) {
      const quotes = await read("robinhood", addresses, undefined, transport);
      assert.deepEqual([...quotes.keys()], addresses);
      assert.ok([...quotes.values()].every((quote) => quote === 2_500_000n));
      assert.equal(requests, cycle + 1);
      context.mock.timers.tick(5 * 60_000);
    }
    context.mock.timers.tick(5 * 60_000);
    assert.equal(
      (await read("robinhood", addresses, AbortSignal.abort(), transport)).size,
      0,
    );
  }
});

test("a failed fallback refresh keeps its eligible quote and a definitive miss clears it", async () => {
  let now = 0;
  const { hasFreshMiss, readPrices: read } = createGeckoTerminalPriceReader(
    () => now,
  );
  const transport = async () =>
    Response.json({
      data: [pool("robinhood", `0x${"5".repeat(40)}`, contract, 40_000, "2.5")],
    });
  const quote = (fetch: typeof transport) =>
    read("robinhood", [contract], undefined, fetch);
  assert.equal((await quote(transport)).get(contract), 2_500_000n);
  now = 5 * 60_000;
  const temporaryFailure = await quote(
    async () => new Response(null, { status: 503 }),
  );
  assert.equal(temporaryFailure.get(contract), 2_500_000n);
  now += 6_500;
  const lowLiquidity = pool(
    "robinhood",
    `0x${"6".repeat(40)}`,
    contract,
    5_000,
    "2.5",
  );
  const invalidPrice = pool(
    "robinhood",
    `0x${"7".repeat(40)}`,
    contract,
    40_000,
    "invalid",
  );
  const malformed = await quote(async () =>
    Response.json({ data: [lowLiquidity, invalidPrice] }),
  );
  assert.equal(malformed.get(contract), 2_500_000n);
  assert.equal(hasFreshMiss("robinhood", contract), false);
  now += 6_500;
  assert.equal(
    (await quote(async () => new Response(null, { status: 404 }))).size,
    0,
  );
  assert.equal(hasFreshMiss("robinhood", contract), true);
});

test("pool quotes age through sleep and stay expired through clock corrections", async (context) => {
  const start = 1_790_000_000_000;
  let elapsed = 0;
  context.mock.timers.enable({ apis: ["Date"], now: start });
  context.mock.method(performance, "now", () => elapsed);
  const reader = createGeckoTerminalPriceReader();
  const quote = await reader.readPrices(
    "robinhood",
    [contract],
    undefined,
    async () =>
      Response.json({
        data: [
          pool("robinhood", `0x${"5".repeat(40)}`, contract, 40_000, "2.5"),
        ],
      }),
  );
  assert.equal(quote.get(contract), 2_500_000n);

  context.mock.timers.setTime(start + 60 * 60_000);
  assert.equal(
    reader.retainedPrices("robinhood", [contract]).get(contract),
    2_500_000n,
  );

  elapsed = 60 * 60_000;
  context.mock.timers.setTime(start + 1_000);
  assert.equal(reader.retainedPrices("robinhood", [contract]).size, 0);
  context.mock.timers.setTime(start - 60 * 60_000);
  assert.equal(reader.retainedPrices("robinhood", [contract]).size, 0);
  await reader.readPrices("robinhood", [contract], undefined, async () =>
    Response.json({ data: [] }),
  );
  assert.equal(reader.hasFreshMiss("robinhood", contract), true);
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
