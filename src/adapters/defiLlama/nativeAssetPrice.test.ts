import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  createEvmChain,
  DEFAULT_EVM_CHAINS,
  type EvmChainConfig,
} from "../../domain/chain";
import {
  DEFI_LLAMA_NATIVE_PRICE_IDENTIFIERS,
  DEFI_LLAMA_PRICE_ORIGIN,
  NativeAssetPriceAdapterError,
  NATIVE_ASSET_PRICE_MAX_RESPONSE_BYTES,
  readNativeAssetPrice,
} from "./nativeAssetPrice";

const NOW_MS = 1_787_112_710_000;
const HISTORICAL_SECONDS = 1_787_026_310;

interface FetchCall {
  readonly url: string;
  readonly init: RequestInit | undefined;
}

function mainnet() {
  return DEFAULT_EVM_CHAINS.find((chain) => chain.id === "eip155:1")!;
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

function quote(identifier: string, price: number): unknown {
  return {
    coins: {
      [identifier]: {
        price,
        symbol: "ETH",
        timestamp: Math.floor(NOW_MS / 1_000),
        confidence: 0.99,
      },
    },
  };
}

function recordingFetch(
  handler: (url: string, init: RequestInit | undefined) => Response,
): { calls: FetchCall[]; fetch: typeof fetch } {
  const calls: FetchCall[] = [];
  return {
    calls,
    fetch: (async (input, init) => {
      const url = String(input);
      calls.push({ url, init });
      return handler(url, init);
    }) as typeof fetch,
  };
}

async function expectFailure(
  promise: Promise<unknown>,
  code: NativeAssetPriceAdapterError["code"],
): Promise<void> {
  await assert.rejects(promise, (error: unknown) => {
    assert.equal(error instanceof NativeAssetPriceAdapterError, true);
    assert.equal((error as NativeAssetPriceAdapterError).code, code);
    assert.equal(
      (error as NativeAssetPriceAdapterError).message,
      "Native asset price is unavailable",
    );
    assert.equal(
      JSON.stringify(error).includes(DEFI_LLAMA_PRICE_ORIGIN),
      false,
    );
    return true;
  });
}

function openBodyResponse(): {
  response: Response;
  cancellations: () => number;
} {
  let count = 0;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"coins":'));
    },
    cancel() {
      count += 1;
    },
  });
  return {
    response: new Response(body, {
      status: 200,
      headers: { "content-type": "application/json" },
    }),
    cancellations: () => count,
  };
}

describe("fixed-purpose DefiLlama native asset price adapter", () => {
  test("uses exact account-free current and 24-hour URLs and returns frozen evidence", async () => {
    const identifier = "coingecko:ethereum";
    const transport = recordingFetch((url) =>
      jsonResponse(
        quote(
          identifier,
          url.includes("/current/") ? 1909.6047273842191 : 1892.7698100462455,
        ),
      ),
    );
    const result = await readNativeAssetPrice(mainnet(), {
      fetch: transport.fetch,
      nowMs: () => NOW_MS,
    });

    assert.deepEqual(
      transport.calls.map(({ url }) => url),
      [
        `${DEFI_LLAMA_PRICE_ORIGIN}/prices/current/${identifier}`,
        `${DEFI_LLAMA_PRICE_ORIGIN}/prices/historical/${HISTORICAL_SECONDS}/${identifier}`,
      ],
    );
    for (const { url, init } of transport.calls) {
      assert.equal(url.includes("0x"), false);
      assert.equal(init?.method, "GET");
      assert.deepEqual(init?.headers, { accept: "application/json" });
      assert.equal(init?.credentials, "omit");
      assert.equal(init?.redirect, "error");
      assert.equal(init?.referrerPolicy, "no-referrer");
      assert.equal(init?.body, undefined);
      assert.equal(init?.signal instanceof AbortSignal, true);
    }
    assert.deepEqual(result, {
      phase: "ready",
      chainId: "eip155:1",
      assetId: "eip155:1/native",
      source: "defillama",
      trust: "third-party-unverified",
      currentUsdMicrodollars: 1_909_604_727n,
      previousUsdMicrodollars: 1_892_769_810n,
      observedAtMs: NOW_MS,
    });
    assert.equal(Object.isFrozen(result), true);
  });

  test("accepts a standards-compatible response from a different fetch implementation", async () => {
    const identifier = "coingecko:ethereum";
    const compatibleResponse = (payload: unknown): Response => {
      const bytes = new TextEncoder().encode(JSON.stringify(payload));
      const response = {
        status: 200,
        ok: true,
        redirected: false,
        headers: new Headers({ "content-type": "application/json" }),
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(bytes);
            controller.close();
          },
        }),
      };
      assert.equal(response instanceof Response, false);
      return response as Response;
    };
    const result = await readNativeAssetPrice(mainnet(), {
      fetch: (async () =>
        compatibleResponse(quote(identifier, 1))) as typeof fetch,
      nowMs: () => NOW_MS,
    });

    assert.equal(result.phase, "ready");
    if (result.phase === "ready") {
      assert.equal(result.currentUsdMicrodollars, 1_000_000n);
      assert.equal(result.previousUsdMicrodollars, 1_000_000n);
    }
  });

  test("uses every exact desktop built-in native identifier", async () => {
    for (const [chainId, identifier] of Object.entries(
      DEFI_LLAMA_NATIVE_PRICE_IDENTIFIERS,
    )) {
      assert.ok(identifier);
      const chain = DEFAULT_EVM_CHAINS.find(
        (candidate) => candidate.id === chainId,
      );
      assert.ok(chain);
      const transport = recordingFetch(() =>
        jsonResponse(quote(identifier, 1)),
      );
      await readNativeAssetPrice(chain, {
        fetch: transport.fetch,
        nowMs: () => NOW_MS,
      });
      assert.deepEqual(
        transport.calls.map(({ url }) => url),
        [
          `${DEFI_LLAMA_PRICE_ORIGIN}/prices/current/${identifier}`,
          `${DEFI_LLAMA_PRICE_ORIGIN}/prices/historical/${HISTORICAL_SECONDS}/${identifier}`,
        ],
      );
    }
  });

  test("keeps a valid current price when historical evidence is absent", async () => {
    const transport = recordingFetch((url) =>
      jsonResponse(
        url.includes("/current/")
          ? quote("coingecko:ethereum", 2_000)
          : { coins: {} },
      ),
    );
    const result = await readNativeAssetPrice(mainnet(), {
      fetch: transport.fetch,
      nowMs: () => NOW_MS,
    });
    assert.equal(result.phase, "ready");
    assert.equal(Object.hasOwn(result, "previousUsdMicrodollars"), false);
  });

  test("returns explicit testnet and unsupported results with zero option or transport access", async () => {
    const testnet = DEFAULT_EVM_CHAINS.find(
      (chain) => chain.id === "eip155:11155111",
    )!;
    const unsupported = createEvmChain({
      id: "eip155:56",
      name: "BNB Smart Chain",
      nativeCurrency: { name: "BNB", symbol: "BNB", decimals: 18 },
      rpcEndpoints: [
        { id: "rpc-1", url: "https://rpc.example", enabled: true },
      ],
      source: "custom",
      enabled: true,
      testnet: false,
    });
    let optionReads = 0;
    const hostileOptions = {};
    Object.defineProperty(hostileOptions, "fetch", {
      enumerable: true,
      get() {
        optionReads += 1;
        throw new Error("must not inspect options");
      },
    });
    assert.deepEqual(await readNativeAssetPrice(testnet, hostileOptions), {
      phase: "unavailable",
      chainId: "eip155:11155111",
      assetId: "eip155:11155111/native",
      reason: "testnet",
    });
    assert.deepEqual(await readNativeAssetPrice(unsupported, hostileOptions), {
      phase: "unavailable",
      chainId: "eip155:56",
      assetId: "eip155:56/native",
      reason: "unsupported-chain",
    });
    assert.equal(optionReads, 0);
  });

  test("rejects invalid clocks and accessor/revoked request boundaries before I/O", async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      return jsonResponse({});
    }) as typeof fetch;
    await expectFailure(
      readNativeAssetPrice(mainnet(), { fetch: fetchImpl, nowMs: () => -1 }),
      "invalid-clock",
    );

    const accessorOptions = { nowMs: () => NOW_MS };
    Object.defineProperty(accessorOptions, "fetch", {
      enumerable: true,
      get: () => fetchImpl,
    });
    await expectFailure(
      readNativeAssetPrice(mainnet(), accessorOptions),
      "invalid-request",
    );

    const { proxy, revoke } = Proxy.revocable(mainnet(), {});
    revoke();
    await expectFailure(
      readNativeAssetPrice(proxy as EvmChainConfig),
      "invalid-request",
    );
    assert.equal(calls, 0);
  });

  test("rejects an oversized endpoint array before consulting ownKeys", async () => {
    let ownKeysCalls = 0;
    const oversized = new Proxy(new Array(1_000_000), {
      ownKeys() {
        ownKeysCalls += 1;
        throw new Error("ownKeys must not run");
      },
    });
    await expectFailure(
      readNativeAssetPrice({
        ...mainnet(),
        rpcEndpoints: oversized as unknown as EvmChainConfig["rpcEndpoints"],
      }),
      "invalid-request",
    );
    assert.equal(ownKeysCalls, 0);
  });

  test("uses AbortSignal and EventTarget intrinsics instead of caller shadows", async () => {
    const parent = new AbortController();
    let shadowReads = 0;
    let shadowAdds = 0;
    let shadowRemoves = 0;
    Object.defineProperties(parent.signal, {
      aborted: {
        configurable: true,
        get() {
          shadowReads += 1;
          if (shadowReads % 2 === 0) throw new Error("shadowed aborted");
          return true;
        },
      },
      addEventListener: {
        configurable: true,
        value() {
          shadowAdds += 1;
        },
      },
      removeEventListener: {
        configurable: true,
        value() {
          shadowRemoves += 1;
          throw new Error("shadowed removal");
        },
      },
    });
    const transport = recordingFetch(() =>
      jsonResponse(quote("coingecko:ethereum", 1)),
    );
    const result = await readNativeAssetPrice(mainnet(), {
      fetch: transport.fetch,
      nowMs: () => NOW_MS,
      signal: parent.signal,
    });
    assert.equal(result.phase, "ready");
    assert.equal(shadowReads, 0);
    assert.equal(shadowAdds, 0);
    assert.equal(shadowRemoves, 0);

    const revoked = Proxy.revocable(parent.signal, {});
    revoked.revoke();
    await expectFailure(
      readNativeAssetPrice(mainnet(), { signal: revoked.proxy }),
      "invalid-request",
    );
  });

  test("rejects media type, HTTP, redirect, declared and streamed oversized bodies", async () => {
    await expectFailure(
      readNativeAssetPrice(mainnet(), {
        fetch: (async () =>
          new Response("{}", {
            status: 200,
            headers: { "content-type": "text/plain" },
          })) as typeof fetch,
        nowMs: () => NOW_MS,
      }),
      "malformed",
    );
    await expectFailure(
      readNativeAssetPrice(mainnet(), {
        fetch: (async () => jsonResponse({}, 503)) as typeof fetch,
        nowMs: () => NOW_MS,
      }),
      "http",
    );
    const redirected = jsonResponse({});
    Object.defineProperty(redirected, "redirected", { value: true });
    await expectFailure(
      readNativeAssetPrice(mainnet(), {
        fetch: (async () => redirected) as typeof fetch,
        nowMs: () => NOW_MS,
      }),
      "http",
    );
    await expectFailure(
      readNativeAssetPrice(mainnet(), {
        fetch: (async () =>
          new Response("{}", {
            headers: {
              "content-type": "application/json",
              "content-length": String(
                NATIVE_ASSET_PRICE_MAX_RESPONSE_BYTES + 1,
              ),
            },
          })) as typeof fetch,
        nowMs: () => NOW_MS,
      }),
      "body-too-large",
    );

    const streamed = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          new Uint8Array(NATIVE_ASSET_PRICE_MAX_RESPONSE_BYTES / 2 + 1),
        );
        controller.enqueue(
          new Uint8Array(NATIVE_ASSET_PRICE_MAX_RESPONSE_BYTES / 2 + 1),
        );
      },
    });
    await expectFailure(
      readNativeAssetPrice(mainnet(), {
        fetch: (async () =>
          new Response(streamed, {
            headers: { "content-type": "application/json" },
          })) as typeof fetch,
        nowMs: () => NOW_MS,
      }),
      "body-too-large",
    );
  });

  test("bounds JSON depth, keys, strings, identity, and numeric price conversion", async () => {
    const malformedPayloads: unknown[] = [
      { coins: {}, extra: true },
      { coins: { other: { price: 1 } } },
      { coins: { "coingecko:ethereum": { price: 1, extra: true } } },
      {
        coins: {
          "coingecko:ethereum": { price: 0 },
        },
      },
      {
        coins: {
          "coingecko:ethereum": { price: 1_000_000_001 },
        },
      },
      {
        coins: {
          "coingecko:ethereum": { price: 1, symbol: "x".repeat(257) },
        },
      },
    ];
    let deep: unknown = null;
    for (let index = 0; index < 10; index += 1) deep = { child: deep };
    malformedPayloads.push(deep);

    for (const payload of malformedPayloads) {
      await expectFailure(
        readNativeAssetPrice(mainnet(), {
          fetch: (async () => jsonResponse(payload)) as typeof fetch,
          nowMs: () => NOW_MS,
        }),
        "malformed",
      );
    }
  });

  test("parent abort settles and cancels a stalled body without a late result", async () => {
    const parent = new AbortController();
    const open = openBodyResponse();
    const pending = readNativeAssetPrice(mainnet(), {
      fetch: (async () => open.response) as typeof fetch,
      nowMs: () => NOW_MS,
      signal: parent.signal,
    });
    await Promise.resolve();
    parent.abort();
    await expectFailure(pending, "cancelled");
    assert.equal(open.cancellations(), 1);
  });

  test("an already-aborted parent wins before transport dispatch", async () => {
    const parent = new AbortController();
    parent.abort();
    let calls = 0;
    await expectFailure(
      readNativeAssetPrice(mainnet(), {
        fetch: (async () => {
          calls += 1;
          return jsonResponse(quote("coingecko:ethereum", 1));
        }) as typeof fetch,
        nowMs: () => NOW_MS,
        signal: parent.signal,
      }),
      "cancelled",
    );
    assert.equal(calls, 0);
  });

  test("the fixed overall timeout includes a hostile stalled body", async (context) => {
    const open = openBodyResponse();
    context.mock.method(globalThis, "setTimeout", ((callback: () => void) => {
      queueMicrotask(callback);
      return 1;
    }) as unknown as typeof setTimeout);
    await expectFailure(
      readNativeAssetPrice(mainnet(), {
        fetch: (async () => open.response) as typeof fetch,
        nowMs: () => NOW_MS,
      }),
      "timeout",
    );
    assert.equal(open.cancellations(), 1);
  });

  test("maps stream failures and caller-spoofed exported errors to transport", async () => {
    const failing = new ReadableStream<Uint8Array>({
      pull() {
        throw new Error("private stream failure");
      },
    });
    await expectFailure(
      readNativeAssetPrice(mainnet(), {
        fetch: (async () =>
          new Response(failing, {
            headers: { "content-type": "application/json" },
          })) as typeof fetch,
        nowMs: () => NOW_MS,
      }),
      "transport",
    );

    const hostile = jsonResponse({});
    Object.defineProperty(hostile, "status", {
      get() {
        throw new NativeAssetPriceAdapterError("body-too-large");
      },
    });
    await expectFailure(
      readNativeAssetPrice(mainnet(), {
        fetch: (async () => hostile) as typeof fetch,
        nowMs: () => NOW_MS,
      }),
      "transport",
    );
  });
});
