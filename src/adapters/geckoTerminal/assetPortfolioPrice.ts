import type { PriceObservationTime } from "../../domain/assetPortfolioPrice";

import { cancelResponseBody, readJsonBody } from "../readJsonBody";
import { elapsedTimeMs } from "./elapsedTime";

const ORIGIN = "https://api.geckoterminal.com/api/v2";
const REQUEST_INTERVAL_MS = 6_500;
const READ_BUDGET_MS = 12_000;
const QUOTE_REFRESH_MS = 5 * 60_000;
const QUOTE_REUSE_MS = 10 * 60_000;
const MAX_CACHE_ENTRIES = 1_000;
const MAX_NEW_LOOKUPS_PER_READ = 4;
const MAX_TOKENS_PER_REQUEST = 30;
const MAX_POOLS_PER_TOKEN = 20;
const MAX_BODY_BYTES = 1024 * 1024;
const MIN_LIQUIDITY_USD = 10_000;
const CONTRACT_ADDRESS = /^0x[0-9a-f]{40}$/u;
const POOL_ADDRESS = /^0x(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;

export const GECKO_TERMINAL_NETWORKS = {
  ethereum: "eth",
  optimism: "optimism",
  bsc: "bsc",
  xdai: "xdai",
  polygon: "polygon_pos",
  avax: "avax",
  robinhood: "robinhood",
  base: "base",
  arbitrum: "arbitrum",
  katana: "katana",
} as const;

type Chain = keyof typeof GECKO_TERMINAL_NETWORKS;
type CacheEntry = {
  readonly attemptedAt?: number;
  readonly preferIndividual?: true;
  readonly quote?: Readonly<{
    checkedAt: number;
    price: bigint | undefined;
    /** Reusing the quote retains its original place in the refresh order. */
    observationTime: PriceObservationTime | undefined;
  }>;
};

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function nonNegative(value: unknown): number | undefined {
  if (
    typeof value !== "number" &&
    (typeof value !== "string" ||
      !/^\d+(?:\.\d+)?(?:e[+-]?\d+)?$/iu.test(value))
  ) {
    return undefined;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

/** Returns null for a confirmed miss and undefined for an inconclusive lookup. */
function bestPoolQuote(
  pools: unknown,
  network: string,
  token: string,
): bigint | null | undefined {
  if (!Array.isArray(pools) || pools.length > MAX_POOLS_PER_TOKEN) {
    throw new Error("Invalid GeckoTerminal pools");
  }
  const tokenId = `${network}_${token}`;
  let bestLiquidity = 0;
  let best: bigint | undefined;
  let incomplete = false;
  for (const candidate of pools) {
    const pool = record(candidate);
    const attrs = record(pool?.attributes);
    const address =
      typeof attrs?.address === "string" ? attrs.address.toLowerCase() : "";
    if (
      !attrs ||
      !POOL_ADDRESS.test(address) ||
      pool?.id !== `${network}_${address}`
    ) {
      incomplete = true;
      continue;
    }
    const liquidity = nonNegative(
      attrs.reserve_in_usd === null ? 0 : attrs.reserve_in_usd,
    );
    const volume = nonNegative(record(attrs.volume_usd)?.h24);
    const trades = record(record(attrs.transactions)?.h24);
    const buys = nonNegative(trades?.buys);
    const sells = nonNegative(trades?.sells);
    const traded = (buys ?? 0) > 0 || (sells ?? 0) > 0;
    const relationships = record(pool.relationships);
    const tokenOnSide = (side: string) =>
      record(record(relationships?.[side])?.data)?.id === tokenId;
    const quotedPrice = tokenOnSide("base_token")
      ? attrs.base_token_price_usd
      : tokenOnSide("quote_token")
        ? attrs.quote_token_price_usd
        : undefined;
    const price = nonNegative(quotedPrice === null ? 0 : quotedPrice);
    if (
      liquidity === undefined ||
      volume === undefined ||
      (!traded && (buys !== 0 || sells !== 0)) ||
      price === undefined
    ) {
      incomplete = true;
      continue;
    }
    if (
      liquidity < MIN_LIQUIDITY_USD ||
      liquidity <= bestLiquidity ||
      volume === 0 ||
      !traded
    )
      continue;
    const micros = Math.round(price * 1_000_000);
    if (micros > 1_000_000_000_000_000) {
      incomplete = true;
      continue;
    }
    if (micros === 0) continue;
    bestLiquidity = liquidity;
    best = BigInt(micros);
  }
  return best ?? (incomplete ? undefined : null);
}

function bulkPoolQuotes(
  payload: Record<string, unknown>,
  network: string,
  addresses: readonly string[],
): ReadonlyMap<string, bigint> {
  const data = payload.data;
  const included = payload.included ?? [];
  if (
    !Array.isArray(data) ||
    data.length > addresses.length ||
    !Array.isArray(included) ||
    included.length > addresses.length * MAX_POOLS_PER_TOKEN
  )
    throw new Error("Invalid GeckoTerminal token batch");

  const pools = new Map<string, Record<string, unknown>>();
  for (const value of included) {
    const pool = record(value);
    if (pool?.type !== "pool" || typeof pool.id !== "string") continue;
    if (pools.has(pool.id)) throw new Error("Duplicate GeckoTerminal pool");
    pools.set(pool.id, pool);
  }
  const byId = new Map(
    addresses.map((address) => [`${network}_${address}`, address]),
  );
  const prices = new Map<string, bigint>();
  for (const value of data) {
    const token = record(value);
    if (token?.type !== "token" || typeof token.id !== "string") continue;
    const address = byId.get(token.id);
    if (!address) continue;
    byId.delete(token.id);
    const topPools = record(record(token.relationships)?.top_pools)?.data;
    if (!Array.isArray(topPools) || topPools.length > MAX_POOLS_PER_TOKEN)
      continue;
    const linked = topPools.flatMap((value) => {
      const link = record(value);
      const pool =
        link?.type === "pool" && typeof link.id === "string"
          ? pools.get(link.id)
          : undefined;
      return pool ? [pool] : [];
    });
    const price = bestPoolQuote(linked, network, address);
    if (typeof price === "bigint") prices.set(address, price);
  }
  return prices;
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0 || signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal.addEventListener("abort", finish, { once: true });
  });
}

function retryAfterMs(headers: Headers): number {
  const retry = headers.get("retry-after")?.trim();
  if (!retry) return 0;
  if (/^\d+(?:\.\d+)?$/u.test(retry)) return Number(retry) * 1_000;
  const serverTime = Date.parse(headers.get("date") ?? "");
  return (
    Date.parse(retry) - (Number.isFinite(serverTime) ? serverTime : Date.now())
  );
}

export function createGeckoTerminalPriceReader(now = elapsedTimeMs) {
  const cache = new Map<string, CacheEntry>();
  let queue: Promise<unknown> = Promise.resolve();
  let nextRequestAt = 0;
  let blockedUntil = 0;
  let rateLimitFailures = 0;

  const hasFreshQuote = (key: string, at = now()) => {
    const quote = cache.get(key)?.quote;
    return quote !== undefined && at - quote.checkedAt < QUOTE_REFRESH_MS;
  };

  function oldestDueAttempt(
    chain: Chain,
    addresses: readonly string[],
  ): number {
    const at = now();
    if (at < blockedUntil) return Infinity;
    const network = GECKO_TERMINAL_NETWORKS[chain];
    let oldest = Infinity;
    for (const address of addresses) {
      const key = `${network}:${address}`;
      const attemptedAt = cache.get(key)?.attemptedAt;
      if (
        (attemptedAt === undefined || at - attemptedAt >= QUOTE_REFRESH_MS) &&
        !hasFreshQuote(key, at)
      )
        oldest = Math.min(oldest, attemptedAt ?? -1);
    }
    return oldest;
  }

  function remember(key: string, entry: CacheEntry): void {
    cache.delete(key);
    cache.set(key, entry);
    if (cache.size > MAX_CACHE_ENTRIES)
      cache.delete(cache.keys().next().value!);
  }

  async function lookup(
    network: string,
    addresses: readonly string[],
    controller: AbortController,
    fetchImpl: typeof fetch,
    observationTime: PriceObservationTime | undefined,
  ): Promise<void> {
    const signal = controller.signal;
    const result = queue.then(async () => {
      const at = now();
      const tokens = addresses.filter(
        (address) => !hasFreshQuote(`${network}:${address}`, at),
      );
      if (tokens.length === 0) return;
      if (signal.aborted || at < blockedUntil) return;
      await wait(nextRequestAt - at, signal);
      if (signal.aborted) return;
      const attemptedAt = now();
      nextRequestAt = attemptedAt + REQUEST_INTERVAL_MS;
      const single = tokens.length === 1 ? tokens[0] : undefined;
      const path = single
        ? `/tokens/${single}/pools?page=1`
        : `/tokens/multi/${tokens.join(",")}?include=top_pools`;
      const key = single ? `${network}:${single}` : undefined;
      if (key) remember(key, { ...cache.get(key), attemptedAt });
      let response: Response | undefined;
      let consumed = false;
      let resolvedBulk = false;
      let settleAbort: () => void = () => undefined;
      const cancelled = new Promise<undefined>((resolve) => {
        settleAbort = () => resolve(undefined);
        signal.addEventListener("abort", settleAbort, { once: true });
      });
      try {
        const fetchPending = fetchImpl(`${ORIGIN}/networks/${network}${path}`, {
          headers: { accept: "application/json" },
          credentials: "omit",
          redirect: "error",
          referrerPolicy: "no-referrer",
          signal,
        }).then((received) => {
          if (signal.aborted) cancelResponseBody(received);
          return received;
        });
        response = await Promise.race([fetchPending, cancelled]);
        if (!response || signal.aborted || response.redirected) return;
        if (response.status === 429) {
          const delay = retryAfterMs(response.headers);
          blockedUntil =
            now() +
            Math.max(
              60_000 * 2 ** Math.min(rateLimitFailures++, 5),
              Number.isFinite(delay) ? delay : 0,
            );
          return;
        }
        let payload: Record<string, unknown> | undefined;
        if (response.status !== 404) {
          const type = response.headers.get("content-type") ?? "";
          const length = Number(response.headers.get("content-length"));
          if (
            response.status !== 200 ||
            !/^application\/(?:vnd\.api\+)?json(?:\s*;|$)/iu.test(type) ||
            length > MAX_BODY_BYTES
          ) {
            return;
          }
          const body = await readJsonBody(
            response,
            controller,
            MAX_BODY_BYTES,
            () => {
              throw new Error("Invalid GeckoTerminal response");
            },
          );
          consumed = true;
          payload = record(body);
          if (!payload || Object.hasOwn(payload, "errors")) return;
        }
        if (signal.aborted) return;
        const checkedAt = now();
        if (key && single) {
          const price = payload
            ? bestPoolQuote(payload.data, network, single)
            : null;
          if (price !== undefined) {
            remember(key, {
              ...cache.get(key),
              attemptedAt,
              quote: { checkedAt, price: price ?? undefined, observationTime },
            });
          }
        } else {
          const prices = payload && bulkPoolQuotes(payload, network, tokens);
          for (const address of tokens) {
            const key = `${network}:${address}`;
            const price = prices?.get(address);
            const prior = cache.get(key);
            // An inconclusive top pool leaves the individual lookup due.
            remember(
              key,
              price === undefined
                ? { ...prior, preferIndividual: true }
                : { attemptedAt, quote: { checkedAt, price, observationTime } },
            );
          }
          resolvedBulk = true;
        }
        rateLimitFailures = 0;
      } finally {
        if (!single && !resolvedBulk) {
          for (const address of tokens) {
            const key = `${network}:${address}`;
            remember(key, { ...cache.get(key), attemptedAt });
          }
        }
        signal.removeEventListener("abort", settleAbort);
        if (response && !consumed) cancelResponseBody(response);
      }
    });
    queue = result.catch(() => undefined);
    return result;
  }

  function retainedQuote(chain: Chain, address: string, at = now()) {
    const quote = cache.get(
      `${GECKO_TERMINAL_NETWORKS[chain]}:${address}`,
    )?.quote;
    return quote && at - quote.checkedAt < QUOTE_REUSE_MS ? quote : undefined;
  }

  function retainedPrices(chain: Chain, addresses: readonly string[]) {
    const prices = new Map<string, bigint>();
    const at = now();
    for (const address of addresses) {
      const price = retainedQuote(chain, address, at)?.price;
      if (price !== undefined) prices.set(address, price);
    }
    return prices;
  }

  function hasFreshMiss(chain: Chain, address: string): boolean {
    const key = `${GECKO_TERMINAL_NETWORKS[chain]}:${address}`;
    return hasFreshQuote(key) && cache.get(key)?.quote?.price === undefined;
  }

  async function readPrices(
    chain: Chain,
    addresses: readonly string[],
    signal: AbortSignal | undefined,
    fetchImpl: typeof fetch,
    observationTime?: PriceObservationTime,
  ): Promise<ReadonlyMap<string, bigint>> {
    const network = GECKO_TERMINAL_NETWORKS[chain];
    const tokens = [...new Set(addresses)].filter((address) =>
      CONTRACT_ADDRESS.test(address),
    );
    const at = now();
    const missing = tokens.filter(
      (address) => !hasFreshQuote(`${network}:${address}`, at),
    );
    if (missing.length === 0 || signal?.aborted || at < blockedUntil)
      return retainedPrices(chain, tokens);
    const lastAttempt = (address: string) =>
      cache.get(`${network}:${address}`)?.attemptedAt ?? -1;
    missing.sort((left, right) => lastAttempt(left) - lastAttempt(right));
    const controller = new AbortController();
    let resolveCancelled: (value: undefined) => void = () => undefined;
    const cancelled = new Promise<undefined>((resolve) => {
      resolveCancelled = resolve;
    });
    const abort = () => {
      controller.abort();
      resolveCancelled(undefined);
    };
    signal?.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(abort, READ_BUDGET_MS);
    const tryLookup = (addresses: readonly string[]) =>
      Promise.race([
        lookup(
          network,
          addresses,
          controller,
          fetchImpl,
          observationTime,
        ).catch(() => undefined),
        cancelled,
      ]);
    try {
      const bulk = missing
        .filter(
          (address) => !cache.get(`${network}:${address}`)?.preferIndividual,
        )
        .slice(0, MAX_TOKENS_PER_REQUEST);
      const useBulk = bulk.length > 1;
      if (useBulk) await tryLookup(bulk);
      const checkedAt = now();
      const unresolved = missing.filter(
        (address) => !hasFreshQuote(`${network}:${address}`, checkedAt),
      );
      const individualBudget = MAX_NEW_LOOKUPS_PER_READ - (useBulk ? 1 : 0);
      for (const address of unresolved.slice(0, individualBudget)) {
        if (controller.signal.aborted || now() < blockedUntil) break;
        await tryLookup([address]);
      }
      return retainedPrices(chain, tokens);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    }
  }

  return {
    hasFreshMiss,
    oldestDueAttempt,
    readPrices,
    retainedPrices,
    retainedQuote,
  };
}
