import { cancelResponseBody, readJsonBody } from "../readJsonBody";

const ORIGIN = "https://api.geckoterminal.com/api/v2";
const REQUEST_INTERVAL_MS = 6_500;
const READ_BUDGET_MS = 12_000;
const QUOTE_TTL_MS = 5 * 60_000;
const MAX_CACHE_ENTRIES = 1_000;
const MAX_NEW_LOOKUPS_PER_READ = 4;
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
type CacheEntry = Readonly<{ checkedAt: number; price: bigint | undefined }>;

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
  payload: unknown,
  network: string,
  token: string,
): bigint | undefined {
  const pools = record(payload)?.data;
  if (!Array.isArray(pools) || pools.length > 20) {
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

export function createGeckoTerminalPriceReader(now = Date.now) {
  const cache = new Map<string, CacheEntry>();
  let queue: Promise<unknown> = Promise.resolve();
  let nextRequestAt = 0;
  let blockedUntil = 0;
  let rateLimitFailures = 0;

  const cached = (key: string) => {
    const entry = cache.get(key);
    return entry && now() - entry.checkedAt < QUOTE_TTL_MS ? entry : undefined;
  };

  async function lookup(
    network: string,
    address: string,
    controller: AbortController,
    fetchImpl: typeof fetch,
  ): Promise<bigint | undefined> {
    const key = `${network}:${address}`;
    const signal = controller.signal;
    const result = queue.then(async () => {
      const found = cached(key);
      if (found) return found.price;
      if (signal.aborted || now() < blockedUntil) return;
      await wait(nextRequestAt - now(), signal);
      if (signal.aborted) return;
      nextRequestAt = now() + REQUEST_INTERVAL_MS;
      let response: Response | undefined;
      let consumed = false;
      let settleAbort: () => void = () => undefined;
      const cancelled = new Promise<undefined>((resolve) => {
        settleAbort = () => resolve(undefined);
        signal.addEventListener("abort", settleAbort, { once: true });
      });
      try {
        const fetchPending = fetchImpl(
          `${ORIGIN}/networks/${network}/tokens/${address}/pools?page=1`,
          {
            headers: { accept: "application/json" },
            credentials: "omit",
            redirect: "error",
            referrerPolicy: "no-referrer",
            signal,
          },
        ).then((received) => {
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
        let price: bigint | undefined;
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
          const payload = await readJsonBody(
            response,
            controller,
            MAX_BODY_BYTES,
            () => {
              throw new Error("Invalid GeckoTerminal response");
            },
          );
          consumed = true;
          price = bestPoolQuote(payload, network, address);
        }
        if (signal.aborted) return;
        rateLimitFailures = 0;
        cache.delete(key);
        cache.set(key, { checkedAt: now(), price });
        if (cache.size > MAX_CACHE_ENTRIES)
          cache.delete(cache.keys().next().value!);
        return price;
      } finally {
        signal.removeEventListener("abort", settleAbort);
        if (response && !consumed) cancelResponseBody(response);
      }
    });
    queue = result.catch(() => undefined);
    return result;
  }

  return async (
    chain: Chain,
    addresses: readonly string[],
    signal: AbortSignal | undefined,
    fetchImpl: typeof fetch,
  ): Promise<ReadonlyMap<string, bigint>> => {
    const network = GECKO_TERMINAL_NETWORKS[chain];
    const prices = new Map<string, bigint>();
    const missing: string[] = [];
    for (const address of new Set(addresses)) {
      if (!CONTRACT_ADDRESS.test(address)) continue;
      const found = cached(`${network}:${address}`);
      if (!found) missing.push(address);
      else if (found.price !== undefined) prices.set(address, found.price);
    }
    if (missing.length === 0 || signal?.aborted || now() < blockedUntil)
      return prices;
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
    try {
      for (const address of missing.slice(0, MAX_NEW_LOOKUPS_PER_READ)) {
        if (controller.signal.aborted || now() < blockedUntil) break;
        const price = await Promise.race([
          lookup(network, address, controller, fetchImpl).catch(
            () => undefined,
          ),
          cancelled,
        ]);
        if (price !== undefined) prices.set(address, price);
      }
      return prices;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    }
  };
}
