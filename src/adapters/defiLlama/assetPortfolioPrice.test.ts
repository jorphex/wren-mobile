import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { getAddress } from "ethers";

import { createUnverifiedErc20AssetDefinition } from "../../domain/asset";
import {
  createEvmChain,
  DEFAULT_EVM_CHAINS,
  type EvmChainConfig,
} from "../../domain/chain";
import {
  ASSET_PORTFOLIO_PRICE_MAX_BODY_BYTES,
  ASSET_PORTFOLIO_PRICE_MAX_TOKENS,
  ASSET_PORTFOLIO_PRICE_ORIGIN,
  AssetPortfolioPriceAdapterError,
  readAssetPortfolioPrices,
} from "./assetPortfolioPrice";

const NOW_MS = 1_787_112_710_000;
const HISTORICAL_SECONDS = 1_787_026_310;
const ACCOUNT = "0x9999999999999999999999999999999999999999";

function mainnet(): EvmChainConfig {
  return DEFAULT_EVM_CHAINS.find((chain) => chain.id === "eip155:1")!;
}

function token(address = `0x${"1".repeat(40)}`, chainId = "eip155:1") {
  return createUnverifiedErc20AssetDefinition({
    chainId,
    contractAddress: getAddress(address),
    name: "Local token",
    symbol: "LOCAL",
    decimals: 18,
  });
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

function quotePayload(prices: Readonly<Record<string, number>>): unknown {
  return {
    coins: Object.fromEntries(
      Object.entries(prices).map(([identifier, price]) => [
        identifier,
        {
          price,
          symbol: "TKN",
          decimals: 18,
          timestamp: Math.floor(NOW_MS / 1_000),
          confidence: 0.99,
        },
      ]),
    ),
  };
}

async function expectFailure(
  promise: Promise<unknown>,
  code: AssetPortfolioPriceAdapterError["code"],
): Promise<void> {
  await assert.rejects(promise, (error: unknown) => {
    assert.equal(error instanceof AssetPortfolioPriceAdapterError, true);
    assert.equal((error as AssetPortfolioPriceAdapterError).code, code);
    assert.equal(
      (error as AssetPortfolioPriceAdapterError).message,
      "Asset portfolio prices are unavailable",
    );
    assert.equal(
      JSON.stringify(error).includes(ASSET_PORTFOLIO_PRICE_ORIGIN),
      false,
    );
    return true;
  });
}

function enabledTestnet(): EvmChainConfig {
  const source = DEFAULT_EVM_CHAINS.find(
    (chain) => chain.id === "eip155:11155111",
  )!;
  return createEvmChain({
    ...source,
    enabled: true,
  });
}

function unsupportedChain(): EvmChainConfig {
  return createEvmChain({
    id: "eip155:999999",
    name: "Unsupported",
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcEndpoints: [
      { id: "rpc-1", url: "https://rpc.example.test", enabled: true },
    ],
    source: "custom",
    enabled: true,
    testnet: false,
  });
}

describe("fixed-purpose DefiLlama asset portfolio adapter", () => {
  test("uses exact account-free combined URLs and returns canonical per-asset evidence", async () => {
    const admitted = token();
    const nativeIdentifier = "coingecko:ethereum";
    const tokenIdentifier = `ethereum:${admitted.contractAddress.toLowerCase()}`;
    const calls: { url: string; init?: RequestInit }[] = [];
    const fetchImpl = (async (input, init) => {
      const url = String(input);
      calls.push({ url, ...(init === undefined ? {} : { init }) });
      return url.includes("/current/")
        ? jsonResponse(
            quotePayload({ [nativeIdentifier]: 2_000, [tokenIdentifier]: 2 }),
          )
        : jsonResponse(
            quotePayload({ [nativeIdentifier]: 1_900, [tokenIdentifier]: 1.5 }),
          );
    }) as typeof fetch;

    const result = await readAssetPortfolioPrices(mainnet(), [admitted], {
      fetch: fetchImpl,
      nowMs: () => NOW_MS,
    });

    const joined = `${nativeIdentifier},${tokenIdentifier}`;
    assert.deepEqual(
      calls.map((call) => call.url),
      [
        `${ASSET_PORTFOLIO_PRICE_ORIGIN}/prices/current/${joined}`,
        `${ASSET_PORTFOLIO_PRICE_ORIGIN}/prices/historical/${HISTORICAL_SECONDS}/${joined}`,
      ],
    );
    assert.equal(
      calls.every((call) => !call.url.includes(ACCOUNT)),
      true,
    );
    for (const call of calls) {
      assert.equal(call.init?.method, "GET");
      assert.deepEqual(call.init?.headers, { accept: "application/json" });
      assert.equal(call.init?.credentials, "omit");
      assert.equal(call.init?.redirect, "error");
      assert.equal(call.init?.referrerPolicy, "no-referrer");
      assert.equal(call.init?.body, undefined);
    }
    assert.deepEqual(result.entries, [
      {
        assetId: "eip155:1/native",
        kind: "native",
        phase: "priced",
        currentUsdMicrodollars: 2_000_000_000n,
        previousUsdMicrodollars: 1_900_000_000n,
      },
      {
        assetId: admitted.assetId,
        kind: "erc20",
        phase: "priced",
        currentUsdMicrodollars: 2_000_000n,
        previousUsdMicrodollars: 1_500_000n,
      },
    ]);
    assert.equal(Object.isFrozen(result), true);
    assert.equal(Object.isFrozen(result.entries), true);
  });

  test("represents omitted current and historical quotes without inventing zero", async () => {
    const admitted = token();
    const fetchImpl: typeof fetch = async (input) => {
      const url = new URL(String(input));
      if (url.hostname === "api.geckoterminal.com") {
        return jsonResponse({ data: [] });
      }
      return url.pathname.includes("/current/")
        ? jsonResponse(quotePayload({ "coingecko:ethereum": 1 }))
        : jsonResponse({ coins: {} });
    };

    const result = await readAssetPortfolioPrices(mainnet(), [admitted], {
      fetch: fetchImpl,
      nowMs: () => NOW_MS,
    });

    assert.deepEqual(result.entries[0], {
      assetId: "eip155:1/native",
      kind: "native",
      phase: "priced",
      currentUsdMicrodollars: 1_000_000n,
      previousUsdMicrodollars: null,
    });
    assert.deepEqual(result.entries[1], {
      assetId: admitted.assetId,
      kind: "erc20",
      phase: "missing",
    });
  });

  test("keeps the current ETH quote when the historical endpoint fails", async () => {
    const fetchImpl = (async (input) =>
      String(input).includes("/current/")
        ? jsonResponse(quotePayload({ "coingecko:ethereum": 1 }))
        : new Response(null, { status: 503 })) as typeof fetch;
    const result = await readAssetPortfolioPrices(mainnet(), [], {
      fetch: fetchImpl,
      nowMs: () => NOW_MS,
    });
    assert.deepEqual(result.entries[0], {
      assetId: "eip155:1/native",
      kind: "native",
      phase: "priced",
      currentUsdMicrodollars: 1_000_000n,
      previousUsdMicrodollars: null,
    });
  });

  test("keeps the current ETH quote when only the historical body times out", async (context) => {
    let expire: () => void = () =>
      assert.fail("Price timeout was not scheduled");
    context.mock.method(globalThis, "setTimeout", ((callback: () => void) => {
      expire = callback;
      return 1;
    }) as unknown as typeof setTimeout);
    let historicalCancelled = false;
    const pending = readAssetPortfolioPrices(mainnet(), [], {
      fetch: async (input) =>
        String(input).includes("/current/")
          ? jsonResponse(quotePayload({ "coingecko:ethereum": 2_300 }))
          : new Response(
              new ReadableStream<Uint8Array>({
                cancel() {
                  historicalCancelled = true;
                },
              }),
              { headers: { "content-type": "application/json" } },
            ),
      nowMs: () => NOW_MS,
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expire();
    const result = await pending;
    assert.deepEqual(result.entries[0], {
      assetId: "eip155:1/native",
      kind: "native",
      phase: "priced",
      currentUsdMicrodollars: 2_300_000_000n,
      previousUsdMicrodollars: null,
    });
    assert.equal(historicalCancelled, true);
  });

  test("returns explicit unavailable entries for testnet and unsupported chains with zero option access", async () => {
    for (const [chain, reason] of [
      [enabledTestnet(), "testnet"],
      [unsupportedChain(), "unsupported-chain"],
    ] as const) {
      let optionReads = 0;
      const options = new Proxy(
        {},
        {
          ownKeys() {
            optionReads += 1;
            throw new Error("must not inspect options");
          },
        },
      );
      const result = await readAssetPortfolioPrices(
        chain,
        [token(undefined, chain.id)],
        options,
      );
      assert.equal(optionReads, 0);
      assert.equal(result.observedAtMs, null);
      assert.equal(
        result.entries.every((entry) => entry.phase === "unavailable"),
        true,
      );
      assert.equal(
        result.entries.every(
          (entry) => entry.phase !== "unavailable" || entry.reason === reason,
        ),
        true,
      );
    }
  });

  test("rejects disabled chains, wrong-chain tokens, duplicates, sparse and oversized lists before transport", async () => {
    let calls = 0;
    const options = {
      fetch: (async () => {
        calls += 1;
        return jsonResponse({ coins: {} });
      }) as typeof fetch,
      nowMs: () => NOW_MS,
    };
    const disabled = createEvmChain({ ...mainnet(), enabled: false });
    await expectFailure(
      readAssetPortfolioPrices(disabled, [], options),
      "invalid-request",
    );
    await expectFailure(
      readAssetPortfolioPrices(
        mainnet(),
        [token(undefined, "eip155:10")],
        options,
      ),
      "invalid-request",
    );
    const admitted = token();
    await expectFailure(
      readAssetPortfolioPrices(mainnet(), [admitted, admitted], options),
      "invalid-request",
    );
    const sparse = new Array(1);
    await expectFailure(
      readAssetPortfolioPrices(mainnet(), sparse, options),
      "invalid-request",
    );
    const oversized = Array.from(
      { length: ASSET_PORTFOLIO_PRICE_MAX_TOKENS + 1 },
      (_, index) => token(`0x${(index + 1).toString(16).padStart(40, "0")}`),
    );
    await expectFailure(
      readAssetPortfolioPrices(mainnet(), oversized, options),
      "invalid-request",
    );
    assert.equal(calls, 0);
  });

  test("accepts WinterCG-compatible responses without global Response identity", async () => {
    const compatible = (payload: unknown): Response => {
      const response = {
        status: 200,
        ok: true,
        redirected: false,
        headers: new Headers({ "content-type": "application/json" }),
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              new TextEncoder().encode(JSON.stringify(payload)),
            );
            controller.close();
          },
        }),
      };
      assert.equal(response instanceof Response, false);
      return response as Response;
    };
    const result = await readAssetPortfolioPrices(mainnet(), [], {
      fetch: (async () =>
        compatible(quotePayload({ "coingecko:ethereum": 1 }))) as typeof fetch,
      nowMs: () => NOW_MS,
    });
    assert.equal(result.entries[0]?.phase, "priced");
  });

  test("bounds response headers, bodies, JSON shape, identifiers, and numeric prices", async () => {
    const cases: (readonly [
      () => Response,
      AssetPortfolioPriceAdapterError["code"],
    ])[] = [
      [
        () => new Response("{}", { headers: { "content-type": "text/plain" } }),
        "malformed",
      ],
      [() => jsonResponse({}, 503), "http"],
      [
        () =>
          new Response("{}", {
            headers: {
              "content-type": "application/json",
              "content-length": String(
                ASSET_PORTFOLIO_PRICE_MAX_BODY_BYTES + 1,
              ),
            },
          }),
        "body-too-large",
      ],
      [
        () => jsonResponse({ coins: { unrequested: { price: 1 } } }),
        "malformed",
      ],
      [
        () =>
          jsonResponse(quotePayload({ "coingecko:ethereum": 1_000_000_001 })),
        "malformed",
      ],
    ];
    for (const [response, code] of cases) {
      await expectFailure(
        readAssetPortfolioPrices(mainnet(), [], {
          fetch: (async () => response()) as typeof fetch,
          nowMs: () => NOW_MS,
        }),
        code,
      );
    }
  });

  test("enforces streamed body cap and maps hostile response access to a coarse error", async () => {
    await expectFailure(
      readAssetPortfolioPrices(mainnet(), [], {
        fetch: (async () => {
          const body = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(
                new Uint8Array(ASSET_PORTFOLIO_PRICE_MAX_BODY_BYTES / 2 + 1),
              );
              controller.enqueue(
                new Uint8Array(ASSET_PORTFOLIO_PRICE_MAX_BODY_BYTES / 2 + 1),
              );
            },
          });
          return new Response(body, {
            headers: { "content-type": "application/json" },
          });
        }) as typeof fetch,
        nowMs: () => NOW_MS,
      }),
      "body-too-large",
    );

    const hostile = jsonResponse({});
    Object.defineProperty(hostile, "status", {
      get() {
        throw new AssetPortfolioPriceAdapterError("body-too-large");
      },
    });
    await expectFailure(
      readAssetPortfolioPrices(mainnet(), [], {
        fetch: (async () => hostile) as typeof fetch,
        nowMs: () => NOW_MS,
      }),
      "transport",
    );
  });

  test("parent cancellation wins and cancels stalled current and historical bodies", async () => {
    const parent = new AbortController();
    let cancellations = 0;
    const fetchImpl = (async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("{"));
          },
          cancel() {
            cancellations += 1;
          },
        }),
        { headers: { "content-type": "application/json" } },
      )) as typeof fetch;
    const pending = readAssetPortfolioPrices(mainnet(), [], {
      fetch: fetchImpl,
      nowMs: () => NOW_MS,
      signal: parent.signal,
    });
    await Promise.resolve();
    parent.abort();
    await expectFailure(pending, "cancelled");
    assert.equal(cancellations, 2);
  });

  test("the overall timeout includes both response bodies", async (context) => {
    context.mock.method(globalThis, "setTimeout", ((callback: () => void) => {
      queueMicrotask(callback);
      return 1;
    }) as unknown as typeof setTimeout);
    await expectFailure(
      readAssetPortfolioPrices(mainnet(), [], {
        fetch: (async () =>
          new Response(new ReadableStream<Uint8Array>({}), {
            headers: { "content-type": "application/json" },
          })) as typeof fetch,
        nowMs: () => NOW_MS,
      }),
      "timeout",
    );
  });

  test("rejects accessor, revoked, and oversized hostile request shapes before I/O", async () => {
    let calls = 0;
    const options = {
      fetch: (async () => {
        calls += 1;
        return jsonResponse({ coins: {} });
      }) as typeof fetch,
      nowMs: () => NOW_MS,
    };
    const accessor = { ...token() };
    Object.defineProperty(accessor, "symbol", {
      enumerable: true,
      get() {
        throw new Error("must not run");
      },
    });
    await expectFailure(
      readAssetPortfolioPrices(mainnet(), [accessor] as never, options),
      "invalid-request",
    );
    const revoked = Proxy.revocable([], {});
    revoked.revoke();
    await expectFailure(
      readAssetPortfolioPrices(mainnet(), revoked.proxy, options),
      "invalid-request",
    );
    let ownKeys = 0;
    const oversized = new Proxy([], {
      getOwnPropertyDescriptor(target, property) {
        if (property === "length") {
          return { configurable: false, enumerable: false, value: 1_000_000 };
        }
        return Reflect.getOwnPropertyDescriptor(target, property);
      },
      ownKeys() {
        ownKeys += 1;
        throw new Error("must fast-fail");
      },
    });
    await expectFailure(
      readAssetPortfolioPrices(mainnet(), oversized, options),
      "invalid-request",
    );
    assert.equal(ownKeys, 0);
    assert.equal(calls, 0);
  });
});
