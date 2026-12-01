import { cancelResponseBody, readJsonBody } from "../readJsonBody";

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
  readonly attemptedAt: number;
  readonly preferIndividual?: true;
  readonly quote?: Readonly<{ checkedAt: number; price: bigint | undefined }>;
};

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function positive(value: unknown): number {
  if (
    typeof value !== "number" &&
    (typeof value !== "string" ||
      !/^\d+(?:\.\d+)?(?:e[+-]?\d+)?$/iu.test(value))
  ) {
    return 0;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function bestPoolQuote(
  pools: unknown,
  network: string,
  token: string,
): bigint | undefined {
  if (!Array.isArray(pools) || pools.length > MAX_POOLS_PER_TOKEN) {
    throw new Error("Invalid GeckoTerminal pools");
  }
  const tokenId = `${network}_${token}`;
  let bestLiquidity = 0;
  let best: bigint | undefined;
  for (const candidate of pools) {
    const pool = record(candidate);
    const attrs = record(pool?.attributes);
    const address =
      typeof attrs?.address === "string" ? attrs.address.toLowerCase() : "";
    if (!POOL_ADDRESS.test(address) || pool?.id !== `${network}_${address}`)
      continue;
    const liquidity = positive(attrs?.reserve_in_usd);
    const trades = record(record(attrs?.transactions)?.h24);
    if (
      liquidity < MIN_LIQUIDITY_USD ||
      liquidity <= bestLiquidity ||
      !positive(record(attrs?.volume_usd)?.h24) ||
      (!positive(trades?.buys) && !positive(trades?.sells))
    ) {
      continue;
    }
    const relationships = record(pool?.relationships);
    const tokenOnSide = (side: string) =>
      record(record(relationships?.[side])?.data)?.id === tokenId;
    const price = tokenOnSide("base_token")
      ? positive(attrs?.base_token_price_usd)
      : tokenOnSide("quote_token")
        ? positive(attrs?.quote_token_price_usd)
        : 0;
    const micros = Math.round(price * 1_000_000);
    if (micros < 1 || micros > 1_000_000_000_000_000) continue;
    bestLiquidity = liquidity;
    best = BigInt(micros);
  }
  return best;
}

function bulkPoolQuotes(
  payload: unknown,
  network: string,
  addresses: readonly string[],
): ReadonlyMap<string, bigint> {
  const response = record(payload);
  const data = response?.data;
  const included = response?.included ?? [];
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
    if (price !== undefined) prices.set(address, price);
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

export function createGeckoTerminalPriceReader(now = () => Date.now()) {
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
      const attemptedAt = cache.get(key)?.attemptedAt ?? -1;
      if (
        (attemptedAt < 0 || at - attemptedAt >= QUOTE_REFRESH_MS) &&
        !hasFreshQuote(key, at)
      )
        oldest = Math.min(oldest, attemptedAt);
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
  ): Promise<void> {
    const signal = controller.signal;
    const result = queue.then(async () => {
      const tokens = addresses.filter(
        (address) => !hasFreshQuote(`${network}:${address}`),
      );
      if (tokens.length === 0) return;
      if (signal.aborted || now() < blockedUntil) return;
      await wait(nextRequestAt - now(), signal);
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
          const retry = response.headers.get("retry-after")?.trim();
          const delay =
            retry && /^\d+(?:\.\d+)?$/u.test(retry)
              ? Number(retry) * 1_000
              : retry
                ? Date.parse(retry) - now()
                : 0;
          blockedUntil =
            now() +
            Math.max(
              60_000 * 2 ** Math.min(rateLimitFailures++, 5),
              Number.isFinite(delay) ? delay : 0,
            );
          return;
        }
        let payload: unknown;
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
          payload = await readJsonBody(
            response,
            controller,
            MAX_BODY_BYTES,
            () => {
              throw new Error("Invalid GeckoTerminal response");
            },
          );
          consumed = true;
        }
        if (signal.aborted) return;
        const checkedAt = now();
        if (key && single) {
          const price =
            response.status === 404
              ? undefined
              : bestPoolQuote(record(payload)?.data, network, single);
          remember(key, {
            ...cache.get(key),
            attemptedAt,
            quote: { checkedAt, price },
          });
        } else {
          const prices =
            response.status === 404
              ? undefined
              : bulkPoolQuotes(payload, network, tokens);
          for (const address of tokens) {
            const key = `${network}:${address}`;
            const price = prices?.get(address);
            const prior = cache.get(key);
            // An inconclusive top pool leaves the individual lookup due.
            remember(
              key,
              price === undefined
                ? { attemptedAt: -1, ...prior, preferIndividual: true }
                : { attemptedAt, quote: { checkedAt, price } },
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

  function retainedPrices(chain: Chain, addresses: readonly string[]) {
    const network = GECKO_TERMINAL_NETWORKS[chain];
    const prices = new Map<string, bigint>();
    const at = now();
    for (const address of addresses) {
      const quote = cache.get(`${network}:${address}`)?.quote;
      if (quote?.price !== undefined && at - quote.checkedAt < QUOTE_REUSE_MS)
        prices.set(address, quote.price);
    }
    return prices;
  }

  async function readPrices(
    chain: Chain,
    addresses: readonly string[],
    signal: AbortSignal | undefined,
    fetchImpl: typeof fetch,
  ): Promise<ReadonlyMap<string, bigint>> {
    const network = GECKO_TERMINAL_NETWORKS[chain];
    const tokens = [...new Set(addresses)].filter((address) =>
      CONTRACT_ADDRESS.test(address),
    );
    const missing = tokens.filter(
      (address) => !hasFreshQuote(`${network}:${address}`),
    );
    if (missing.length === 0 || signal?.aborted || now() < blockedUntil)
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
        lookup(network, addresses, controller, fetchImpl).catch(
          () => undefined,
        ),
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
      const unresolved = missing.filter(
        (address) => !hasFreshQuote(`${network}:${address}`),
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

  return { oldestDueAttempt, readPrices, retainedPrices };
}
