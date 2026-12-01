import { createEvmChain, type EvmChainConfig } from "../../domain/chain";
import {
  revalidateErc20AssetDefinition,
  type Erc20AssetDefinition,
} from "../../domain/asset";
import {
  createAssetPortfolioPriceObservation,
  type AssetPortfolioPriceEntry,
  type AssetPortfolioPriceEntryInput,
  type AssetPortfolioPriceObservation,
  type AssetPortfolioPriceUnavailableReason,
  type PriceObservationTime,
} from "../../domain/assetPortfolioPrice";
import { cancelResponseBody, readJsonBody } from "../readJsonBody";
import {
  createGeckoTerminalPriceReader,
  type GECKO_TERMINAL_NETWORKS,
} from "../geckoTerminal/assetPortfolioPrice";

export const ASSET_PORTFOLIO_PRICE_ORIGIN = "https://coins.llama.fi" as const;
export const ASSET_PORTFOLIO_PRICE_TIMEOUT_MS = 10_000;
export const ASSET_PORTFOLIO_PRICE_MAX_BODY_BYTES = 1024 * 1024;
export const ASSET_PORTFOLIO_PRICE_MAX_TOKENS = 16;
export const ASSET_PORTFOLIO_PRICE_MAX_URL_LENGTH = 2_048;

export const DEFI_LLAMA_PORTFOLIO_CHAINS: Readonly<
  Partial<Record<EvmChainConfig["id"], ChainPriceConfig>>
> = Object.freeze({
  "eip155:1": Object.freeze({
    chain: "ethereum",
    native: "coingecko:ethereum",
  }),
  "eip155:10": Object.freeze({
    chain: "optimism",
    native: "coingecko:ethereum",
  }),
  "eip155:56": Object.freeze({ chain: "bsc", native: "coingecko:binancecoin" }),
  "eip155:100": Object.freeze({ chain: "xdai", native: "coingecko:xdai" }),
  "eip155:137": Object.freeze({
    chain: "polygon",
    native: "coingecko:polygon-ecosystem-token",
  }),
  "eip155:4663": Object.freeze({
    chain: "robinhood",
    native: "coingecko:ethereum",
  }),
  "eip155:8453": Object.freeze({
    chain: "base",
    native: "coingecko:ethereum",
  }),
  "eip155:42161": Object.freeze({
    chain: "arbitrum",
    native: "coingecko:ethereum",
  }),
  "eip155:43114": Object.freeze({
    chain: "avax",
    native: "coingecko:avalanche-2",
  }),
  "eip155:747474": Object.freeze({
    chain: "katana",
    native: "coingecko:ethereum",
  }),
});

const MAX_DATE_MILLISECONDS = 8_640_000_000_000_000;
const MAX_USD_MICRODOLLARS = 1_000_000_000_000_000n;
const ONE_DAY_SECONDS = 24 * 60 * 60;
const MAX_JSON_DEPTH = 8;
const MAX_JSON_NODES = 256;
const MAX_JSON_OBJECT_KEYS = 20;
const MAX_JSON_ARRAY_LENGTH = 20;
const MAX_JSON_STRING_LENGTH = 256;
const CHAIN_KEYS = Object.freeze([
  "id",
  "name",
  "nativeCurrency",
  "rpcEndpoints",
  "source",
  "enabled",
  "testnet",
]);
const CURRENCY_KEYS = Object.freeze(["name", "symbol", "decimals"]);
const ENDPOINT_KEYS = Object.freeze(["id", "url", "enabled"]);
const OPTION_KEYS = Object.freeze(["signal", "nowMs", "deferHistory", "fetch"]);
const QUOTE_KEYS = Object.freeze([
  "price",
  "symbol",
  "decimals",
  "timestamp",
  "confidence",
]);
const ABORTED_GETTER = Object.getOwnPropertyDescriptor(
  AbortSignal.prototype,
  "aborted",
)?.get;
const ADD_EVENT_LISTENER = AbortSignal.prototype.addEventListener;
const REMOVE_EVENT_LISTENER = AbortSignal.prototype.removeEventListener;

export type AssetPortfolioPriceAdapterErrorCode =
  | "invalid-request"
  | "invalid-clock"
  | "cancelled"
  | "timeout"
  | "transport"
  | "http"
  | "body-too-large"
  | "malformed";

/** Coarse by design: request URLs, statuses, and remote content never escape. */
export class AssetPortfolioPriceAdapterError extends Error {
  constructor(readonly code: AssetPortfolioPriceAdapterErrorCode) {
    super("Asset portfolio prices are unavailable");
    this.name = "AssetPortfolioPriceAdapterError";
  }
}

export interface AssetPortfolioPriceReadOptions {
  readonly signal?: AbortSignal;
  readonly nowMs?: () => number;
  /** Schedules enrichment after current quotes. No due fallback ranks as Infinity. */
  readonly deferHistory?: (
    load: () => Promise<AssetPortfolioPriceObservation>,
    oldestDueFallbackAttempt?: () => number,
  ) => void;
  /** Test seam only. Production callers use the fixed global transport. */
  readonly fetch?: typeof fetch;
}

type ExactRecord = Record<string, unknown>;
type ChainPriceConfig = Readonly<{
  chain: keyof typeof GECKO_TERMINAL_NETWORKS;
  native: string;
}>;
const geckoTerminalPrices = createGeckoTerminalPriceReader();

export function retainedAssetPoolQuote(
  chainId: EvmChainConfig["id"],
  assetId: string,
) {
  const config = DEFI_LLAMA_PORTFOLIO_CHAINS[chainId];
  return (
    config &&
    geckoTerminalPrices.retainedQuote(
      config.chain,
      assetId.slice(`${chainId}/erc20:`.length),
    )
  );
}

/** A previously displayed pool price may outlive its memory-cache eligibility. */
export function canRetainPortfolioPrice(
  chainId: EvmChainConfig["id"],
  entry: AssetPortfolioPriceEntry,
): boolean {
  if (entry.phase !== "priced" || entry.source !== "geckoterminal") return true;
  return (
    retainedAssetPoolQuote(chainId, entry.assetId)?.price ===
    entry.currentUsdMicrodollars
  );
}

const OWNED_ERRORS = new WeakSet<AssetPortfolioPriceAdapterError>();

function fail(code: AssetPortfolioPriceAdapterErrorCode): never {
  const error = new AssetPortfolioPriceAdapterError(code);
  OWNED_ERRORS.add(error);
  throw error;
}

function captureRecord(candidate: unknown, maximumKeys = 16): ExactRecord {
  if (!candidate || typeof candidate !== "object") {
    return fail("invalid-request");
  }
  let prototype: object | null;
  let keys: readonly PropertyKey[];
  try {
    if (Array.isArray(candidate)) return fail("invalid-request");
    prototype = Object.getPrototypeOf(candidate) as object | null;
    keys = Reflect.ownKeys(candidate);
  } catch {
    return fail("invalid-request");
  }
  if (
    (prototype !== Object.prototype && prototype !== null) ||
    keys.length > maximumKeys ||
    keys.some((key) => typeof key !== "string" || key.length > 64)
  ) {
    return fail("invalid-request");
  }
  const captured = Object.create(null) as ExactRecord;
  for (const key of keys) {
    let descriptor: PropertyDescriptor | undefined;
    try {
      descriptor = Object.getOwnPropertyDescriptor(candidate, key);
    } catch {
      return fail("invalid-request");
    }
    if (!descriptor?.enumerable || !("value" in descriptor)) {
      return fail("invalid-request");
    }
    captured[key as string] = descriptor.value;
  }
  return captured;
}

function captureDenseArray(
  candidate: unknown,
  minimum: number,
  maximum: number,
): readonly unknown[] {
  let prototype: object | null;
  let lengthDescriptor: PropertyDescriptor | undefined;
  try {
    if (!Array.isArray(candidate)) return fail("invalid-request");
    prototype = Object.getPrototypeOf(candidate) as object | null;
    lengthDescriptor = Object.getOwnPropertyDescriptor(candidate, "length");
  } catch {
    return fail("invalid-request");
  }
  if (
    prototype !== Array.prototype ||
    !lengthDescriptor ||
    lengthDescriptor.enumerable ||
    !("value" in lengthDescriptor) ||
    !Number.isSafeInteger(lengthDescriptor.value) ||
    lengthDescriptor.value < minimum ||
    lengthDescriptor.value > maximum
  ) {
    return fail("invalid-request");
  }
  const length = lengthDescriptor.value as number;
  let keys: readonly PropertyKey[];
  try {
    keys = Reflect.ownKeys(candidate);
  } catch {
    return fail("invalid-request");
  }
  if (
    keys.length !== length + 1 ||
    keys.some(
      (key) =>
        key !== "length" &&
        (typeof key !== "string" ||
          !/^(?:0|[1-9][0-9]*)$/u.test(key) ||
          Number(key) >= length),
    )
  ) {
    return fail("invalid-request");
  }
  const captured: unknown[] = [];
  for (let index = 0; index < length; index += 1) {
    let descriptor: PropertyDescriptor | undefined;
    try {
      descriptor = Object.getOwnPropertyDescriptor(candidate, String(index));
    } catch {
      return fail("invalid-request");
    }
    if (!descriptor?.enumerable || !("value" in descriptor)) {
      return fail("invalid-request");
    }
    captured.push(descriptor.value);
  }
  return captured;
}

function requireExactKeys(
  record: ExactRecord,
  expected: readonly string[],
): void {
  const keys = Object.keys(record);
  if (
    keys.length !== expected.length ||
    keys.some((key) => !expected.includes(key))
  ) {
    fail("invalid-request");
  }
}

function revalidateChain(candidate: unknown): EvmChainConfig {
  const chain = captureRecord(candidate);
  const hasExplorer = Object.hasOwn(chain, "explorer");
  requireExactKeys(
    chain,
    hasExplorer ? [...CHAIN_KEYS, "explorer"] : CHAIN_KEYS,
  );
  const currency = captureRecord(chain.nativeCurrency);
  requireExactKeys(currency, CURRENCY_KEYS);
  const endpoints = captureDenseArray(chain.rpcEndpoints, 1, 5).map(
    (candidateEndpoint) => {
      const endpoint = captureRecord(candidateEndpoint);
      requireExactKeys(endpoint, ENDPOINT_KEYS);
      return endpoint;
    },
  );
  const boundedString = (value: unknown, maximum: number): value is string =>
    typeof value === "string" && value.length > 0 && value.length <= maximum;
  if (
    !boundedString(chain.id, 64) ||
    !boundedString(chain.name, 512) ||
    !boundedString(currency.name, 256) ||
    !boundedString(currency.symbol, 128) ||
    (hasExplorer && !boundedString(chain.explorer, 4_096)) ||
    endpoints.some(
      (endpoint) =>
        !boundedString(endpoint.id, 256) || !boundedString(endpoint.url, 4_096),
    )
  ) {
    return fail("invalid-request");
  }
  let canonical: EvmChainConfig;
  try {
    canonical = createEvmChain({
      id: chain.id,
      name: chain.name,
      nativeCurrency: currency as unknown as EvmChainConfig["nativeCurrency"],
      rpcEndpoints: endpoints as unknown as EvmChainConfig["rpcEndpoints"],
      source: chain.source as EvmChainConfig["source"],
      enabled: chain.enabled as boolean,
      testnet: chain.testnet as boolean,
      ...(hasExplorer ? { explorer: chain.explorer as string } : {}),
    });
  } catch {
    return fail("invalid-request");
  }
  if (
    canonical.id !== chain.id ||
    canonical.name !== chain.name ||
    canonical.source !== chain.source ||
    canonical.enabled !== chain.enabled ||
    canonical.testnet !== chain.testnet ||
    canonical.nativeCurrency.name !== currency.name ||
    canonical.nativeCurrency.symbol !== currency.symbol ||
    canonical.nativeCurrency.decimals !== currency.decimals ||
    (hasExplorer
      ? canonical.explorer !== chain.explorer
      : canonical.explorer !== undefined) ||
    canonical.rpcEndpoints.length !== endpoints.length ||
    canonical.rpcEndpoints.some((endpoint, index) => {
      const captured = endpoints[index];
      return (
        captured === undefined ||
        endpoint.id !== captured.id ||
        endpoint.url !== captured.url ||
        endpoint.enabled !== captured.enabled
      );
    }) ||
    !canonical.enabled
  ) {
    return fail("invalid-request");
  }
  return canonical;
}

function revalidateTokens(
  candidate: unknown,
  chain: EvmChainConfig,
): readonly Erc20AssetDefinition[] {
  const tokens = captureDenseArray(
    candidate,
    0,
    ASSET_PORTFOLIO_PRICE_MAX_TOKENS,
  );
  const result: Erc20AssetDefinition[] = [];
  const identities = new Set<string>();
  for (const tokenCandidate of tokens) {
    let token: Erc20AssetDefinition;
    try {
      token = revalidateErc20AssetDefinition(tokenCandidate);
    } catch {
      return fail("invalid-request");
    }
    if (token.chainId !== chain.id || identities.has(token.assetId)) {
      return fail("invalid-request");
    }
    identities.add(token.assetId);
    result.push(token);
  }
  return Object.freeze(result);
}

function readAbortState(signal: AbortSignal): boolean {
  if (ABORTED_GETTER === undefined) return fail("invalid-request");
  let value: unknown;
  try {
    value = Reflect.apply(ABORTED_GETTER, signal, []);
  } catch {
    return fail("invalid-request");
  }
  if (typeof value !== "boolean") return fail("invalid-request");
  return value;
}

function addAbortListener(signal: AbortSignal, listener: () => void): void {
  try {
    Reflect.apply(ADD_EVENT_LISTENER, signal, [
      "abort",
      listener,
      { once: true },
    ]);
  } catch {
    return fail("invalid-request");
  }
}

function removeAbortListener(signal: AbortSignal, listener: () => void): void {
  try {
    Reflect.apply(REMOVE_EVENT_LISTENER, signal, ["abort", listener]);
  } catch {
    // Cleanup cannot change the coarse terminal outcome.
  }
}

function captureOptions(candidate: unknown): Readonly<{
  signal?: AbortSignal;
  nowMs: () => number;
  fetchImpl: typeof fetch;
  deferHistory?: AssetPortfolioPriceReadOptions["deferHistory"];
}> {
  const options = captureRecord(candidate);
  const keys = Object.keys(options);
  if (keys.some((key) => !OPTION_KEYS.includes(key))) {
    return fail("invalid-request");
  }
  let signal: AbortSignal | undefined;
  if (options.signal !== undefined) {
    if (!options.signal || typeof options.signal !== "object") {
      return fail("invalid-request");
    }
    signal = options.signal as AbortSignal;
    readAbortState(signal);
  }
  const nowMs = options.nowMs ?? Date.now;
  const fetchImpl = options.fetch ?? fetch;
  const deferHistory = options.deferHistory;
  if (
    typeof nowMs !== "function" ||
    typeof fetchImpl !== "function" ||
    (deferHistory !== undefined && typeof deferHistory !== "function")
  ) {
    return fail("invalid-request");
  }
  return Object.freeze({
    ...(signal === undefined ? {} : { signal }),
    nowMs: nowMs as () => number,
    fetchImpl: fetchImpl as typeof fetch,
    deferHistory:
      deferHistory as AssetPortfolioPriceReadOptions["deferHistory"],
  });
}

function readTime(nowMs: () => number): number {
  let value: number;
  try {
    value = nowMs();
  } catch {
    return fail("invalid-clock");
  }
  if (
    !Number.isSafeInteger(value) ||
    value < ONE_DAY_SECONDS * 1_000 ||
    value > MAX_DATE_MILLISECONDS
  ) {
    return fail("invalid-clock");
  }
  return value;
}

function unavailableEntries(
  chain: EvmChainConfig,
  tokens: readonly Erc20AssetDefinition[],
  reason: AssetPortfolioPriceUnavailableReason,
): readonly AssetPortfolioPriceEntryInput[] {
  return [
    {
      assetId: `${chain.id}/native`,
      kind: "native",
      phase: "unavailable",
      reason,
    },
    ...tokens.map((token) => ({
      assetId: token.assetId,
      kind: "erc20" as const,
      phase: "unavailable" as const,
      reason,
    })),
  ];
}

function requestUrl(path: string, identifiers: readonly string[]): string {
  const url = `${ASSET_PORTFOLIO_PRICE_ORIGIN}/prices/${path}/${identifiers.join(",")}`;
  if (url.length > ASSET_PORTFOLIO_PRICE_MAX_URL_LENGTH) {
    return fail("invalid-request");
  }
  return url;
}

function assertBoundedJson(candidate: unknown): void {
  const stack: { value: unknown; depth: number }[] = [
    { value: candidate, depth: 0 },
  ];
  let nodes = 0;
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) break;
    nodes += 1;
    if (nodes > MAX_JSON_NODES || current.depth > MAX_JSON_DEPTH) {
      return fail("malformed");
    }
    if (typeof current.value === "string") {
      if (current.value.length > MAX_JSON_STRING_LENGTH) {
        return fail("malformed");
      }
      continue;
    }
    if (
      current.value === null ||
      typeof current.value === "boolean" ||
      typeof current.value === "number"
    ) {
      continue;
    }
    if (Array.isArray(current.value)) {
      if (current.value.length > MAX_JSON_ARRAY_LENGTH)
        return fail("malformed");
      for (const value of current.value) {
        stack.push({ value, depth: current.depth + 1 });
      }
      continue;
    }
    if (!current.value || typeof current.value !== "object") {
      return fail("malformed");
    }
    if (Object.getPrototypeOf(current.value) !== Object.prototype) {
      return fail("malformed");
    }
    const entries = Object.entries(current.value);
    if (entries.length > MAX_JSON_OBJECT_KEYS) return fail("malformed");
    for (const [key, value] of entries) {
      if (key.length > MAX_JSON_STRING_LENGTH) return fail("malformed");
      stack.push({ value, depth: current.depth + 1 });
    }
  }
}

async function readBoundedJson(
  response: Response,
  controller: AbortController,
): Promise<unknown> {
  const contentType = response.headers.get("content-type");
  if (
    contentType === null ||
    contentType.length > 256 ||
    !/^application\/json(?:\s*;|$)/iu.test(contentType)
  ) {
    return fail("malformed");
  }
  const contentLength = response.headers.get("content-length");
  if (contentLength !== null) {
    if (
      contentLength.length > 16 ||
      !/^(?:0|[1-9][0-9]*)$/u.test(contentLength)
    ) {
      return fail("malformed");
    }
    if (Number(contentLength) > ASSET_PORTFOLIO_PRICE_MAX_BODY_BYTES) {
      return fail("body-too-large");
    }
  }
  const parsed = await readJsonBody(
    response,
    controller,
    ASSET_PORTFOLIO_PRICE_MAX_BODY_BYTES,
    fail,
  );
  assertBoundedJson(parsed);
  return parsed;
}

function priceToMicrodollars(candidate: unknown): bigint | undefined {
  if (typeof candidate !== "number" || !Number.isFinite(candidate)) {
    return fail("malformed");
  }
  const scaled = candidate * 1_000_000;
  if (candidate <= 0 || !Number.isSafeInteger(Math.round(scaled))) {
    return fail("malformed");
  }
  const result = BigInt(Math.round(scaled));
  if (result > MAX_USD_MICRODOLLARS) return fail("malformed");
  return result === 0n ? undefined : result;
}

function parseQuotes(
  payload: unknown,
  requested: ReadonlySet<string>,
): ReadonlyMap<string, bigint> {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return fail("malformed");
  }
  const root = payload as Record<string, unknown>;
  if (
    Object.getPrototypeOf(root) !== Object.prototype ||
    Object.keys(root).length !== 1 ||
    !Object.hasOwn(root, "coins")
  ) {
    return fail("malformed");
  }
  const coins = root.coins;
  if (!coins || typeof coins !== "object" || Array.isArray(coins)) {
    return fail("malformed");
  }
  const coinRecord = coins as Record<string, unknown>;
  if (Object.getPrototypeOf(coinRecord) !== Object.prototype) {
    return fail("malformed");
  }
  const keys = Object.keys(coinRecord);
  if (keys.length > requested.size || keys.some((key) => !requested.has(key))) {
    return fail("malformed");
  }
  const result = new Map<string, bigint>();
  for (const key of keys) {
    const candidate = coinRecord[key];
    if (
      !candidate ||
      typeof candidate !== "object" ||
      Array.isArray(candidate) ||
      Object.getPrototypeOf(candidate) !== Object.prototype
    ) {
      return fail("malformed");
    }
    const quote = candidate as Record<string, unknown>;
    const quoteKeys = Object.keys(quote);
    if (
      !Object.hasOwn(quote, "price") ||
      quoteKeys.length > QUOTE_KEYS.length ||
      quoteKeys.some((quoteKey) => !QUOTE_KEYS.includes(quoteKey))
    ) {
      return fail("malformed");
    }
    if (
      Object.hasOwn(quote, "symbol") &&
      (typeof quote.symbol !== "string" || quote.symbol.length > 32)
    ) {
      return fail("malformed");
    }
    if (
      Object.hasOwn(quote, "decimals") &&
      (typeof quote.decimals !== "number" ||
        !Number.isSafeInteger(quote.decimals) ||
        quote.decimals < 0 ||
        quote.decimals > 255)
    ) {
      return fail("malformed");
    }
    if (
      Object.hasOwn(quote, "timestamp") &&
      (typeof quote.timestamp !== "number" ||
        !Number.isSafeInteger(quote.timestamp) ||
        quote.timestamp < 0)
    ) {
      return fail("malformed");
    }
    if (
      Object.hasOwn(quote, "confidence") &&
      (typeof quote.confidence !== "number" ||
        !Number.isFinite(quote.confidence) ||
        quote.confidence < 0 ||
        quote.confidence > 1)
    ) {
      return fail("malformed");
    }
    const price = priceToMicrodollars(quote.price);
    if (price !== undefined) result.set(key, price);
  }
  return result;
}

async function fetchQuotes(
  fetchImpl: typeof fetch,
  url: string,
  controller: AbortController,
  requested: ReadonlySet<string>,
): Promise<ReadonlyMap<string, bigint>> {
  let response: Response | undefined;
  let consumed = false;
  try {
    try {
      response = await fetchImpl(url, {
        method: "GET",
        headers: { accept: "application/json" },
        credentials: "omit",
        redirect: "error",
        referrerPolicy: "no-referrer",
        signal: controller.signal,
      });
    } catch {
      return fail("transport");
    }
    if (response.status !== 200 || !response.ok || response.redirected) {
      return fail("http");
    }
    const payload = await readBoundedJson(response, controller);
    consumed = true;
    return parseQuotes(payload, requested);
  } finally {
    if (response !== undefined && !consumed) cancelResponseBody(response);
  }
}

/**
 * Reads fixed-purpose price evidence without sending an account address.
 * DefiLlama can still observe the selected chain and admitted token set, which
 * may be identifying; callers must not add account-derived request fields.
 */
export async function readAssetPortfolioPrices(
  chainCandidate: EvmChainConfig,
  tokensCandidate: readonly Erc20AssetDefinition[],
  optionsCandidate: AssetPortfolioPriceReadOptions = {},
  observationTime?: PriceObservationTime,
): Promise<AssetPortfolioPriceObservation> {
  const chain = revalidateChain(chainCandidate);
  const tokens = revalidateTokens(tokensCandidate, chain);
  const config =
    chain.source === "builtin"
      ? DEFI_LLAMA_PORTFOLIO_CHAINS[chain.id]
      : undefined;
  const unavailableReason: AssetPortfolioPriceUnavailableReason | undefined =
    chain.testnet
      ? "testnet"
      : config === undefined
        ? "unsupported-chain"
        : undefined;
  if (unavailableReason !== undefined) {
    return createAssetPortfolioPriceObservation({
      chainId: chain.id,
      observedAtMs: null,
      entries: unavailableEntries(chain, tokens, unavailableReason),
    });
  }

  const supportedConfig = config as ChainPriceConfig;
  const tokenTargets = tokens.map(({ assetId, contractAddress }) => {
    const address = contractAddress.toLowerCase();
    return {
      assetId,
      address,
      identifier: `${supportedConfig.chain}:${address}`,
    };
  });
  const primaryIdentifiers = [
    supportedConfig.native,
    ...(supportedConfig.chain === "robinhood"
      ? []
      : tokenTargets.map(({ identifier }) => identifier)),
  ];
  const requested = new Set(primaryIdentifiers);
  const options = captureOptions(optionsCandidate);
  const observedAtMs = readTime(options.nowMs);
  const historicalSeconds = Math.floor(observedAtMs / 1_000) - ONE_DAY_SECONDS;
  const currentUrl = requestUrl("current", primaryIdentifiers);
  const historicalUrl = requestUrl(
    `historical/${historicalSeconds}`,
    primaryIdentifiers,
  );
  const fallbackAddresses = (
    current: ReadonlyMap<string, bigint> | undefined,
  ) =>
    tokenTargets.flatMap(({ identifier, address }) =>
      current?.has(identifier) ? [] : [address],
    );
  const observe = (
    current: ReadonlyMap<string, bigint> | undefined,
    historical?: ReadonlyMap<string, bigint>,
  ) => {
    const fallback = geckoTerminalPrices.retainedPrices(
      supportedConfig.chain,
      fallbackAddresses(current),
    );
    const entry = (
      assetId: string,
      kind: "native" | "erc20",
      identifier: string,
      address?: string,
    ): AssetPortfolioPriceEntryInput => {
      const primary = current?.get(identifier);
      const pool = address === undefined ? undefined : fallback.get(address);
      if (primary !== undefined) {
        return {
          assetId,
          kind,
          phase: "priced",
          currentUsdMicrodollars: primary,
          previousUsdMicrodollars: historical?.get(identifier) ?? null,
        };
      }
      if (pool !== undefined) {
        return {
          assetId,
          kind,
          phase: "priced",
          source: "geckoterminal",
          currentUsdMicrodollars: pool,
          previousUsdMicrodollars: null,
        };
      }
      const primarySettled =
        current !== undefined || !requested.has(identifier);
      const fallbackSettled =
        address === undefined ||
        geckoTerminalPrices.hasFreshMiss(supportedConfig.chain, address);
      return {
        assetId,
        kind,
        phase: primarySettled && fallbackSettled ? "missing" : "unobserved",
      };
    };
    return createAssetPortfolioPriceObservation({
      chainId: chain.id,
      observedAtMs,
      entries: [
        entry(`${chain.id}/native`, "native", supportedConfig.native),
        ...tokenTargets.map(({ assetId, identifier, address }) =>
          entry(assetId, "erc20", identifier, address),
        ),
      ],
    });
  };
  const quotes = (url: string, controller: AbortController) =>
    fetchQuotes(options.fetchImpl, url, controller, requested);
  const fallback = (current: ReadonlyMap<string, bigint> | undefined) =>
    geckoTerminalPrices.readPrices(
      supportedConfig.chain,
      fallbackAddresses(current),
      options.signal,
      options.fetchImpl,
      observationTime ?? { observedAtMs },
    );
  const allowFallbackAfterFailure = (error: unknown) => {
    if (tokens.length === 0 || options.signal?.aborted) throw error;
    return undefined;
  };

  if (options.deferHistory) {
    const current = await withPriceRead(
      options,
      async (controller, timedOut) => {
        const result = await quotes(currentUrl, controller);
        if (timedOut()) return fail("timeout");
        return result;
      },
    ).catch(allowFallbackAfterFailure);
    const addresses = fallbackAddresses(current);
    options.deferHistory(
      async () => {
        const [historical] = await Promise.all([
          current?.size
            ? withPriceRead(options, async (controller, timedOut) => {
                const result = await quotes(historicalUrl, controller);
                if (timedOut()) return fail("timeout");
                return result;
              }).catch(() => undefined)
            : undefined,
          fallback(current),
        ]);
        if (options.signal?.aborted) return fail("cancelled");
        return observe(current, historical);
      },
      () =>
        geckoTerminalPrices.oldestDueAttempt(supportedConfig.chain, addresses),
    );
    return observe(current);
  }

  const { current, historical } = await withPriceRead(
    options,
    async (controller, timedOut) => {
      const currentQuotes = quotes(currentUrl, controller);
      const history = quotes(historicalUrl, controller).catch(() => undefined);
      const current = await currentQuotes;
      if (options.signal && readAbortState(options.signal)) {
        return fail("cancelled");
      }
      if (timedOut()) return fail("timeout");
      const historical = await history;
      return { current, historical: timedOut() ? undefined : historical };
    },
  ).catch((error: unknown) => ({
    current: allowFallbackAfterFailure(error),
    historical: undefined,
  }));
  await fallback(current);
  if (options.signal?.aborted) return fail("cancelled");
  return observe(current, historical);
}

async function withPriceRead<Result>(
  options: ReturnType<typeof captureOptions>,
  read: (
    controller: AbortController,
    timedOut: () => boolean,
  ) => Promise<Result>,
): Promise<Result> {
  const controller = new AbortController();
  let parentCancelled = false;
  let timedOut = false;
  const onParentAbort = (): void => {
    parentCancelled = true;
    controller.abort();
  };
  if (options.signal && readAbortState(options.signal))
    return fail("cancelled");
  if (options.signal) {
    addAbortListener(options.signal, onParentAbort);
    if (readAbortState(options.signal)) onParentAbort();
    if (parentCancelled) {
      removeAbortListener(options.signal, onParentAbort);
      return fail("cancelled");
    }
  }
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, ASSET_PORTFOLIO_PRICE_TIMEOUT_MS);
  const callerCancelled = () =>
    parentCancelled ||
    (options.signal !== undefined && readAbortState(options.signal));
  const classify = (error: unknown): never => {
    if (callerCancelled()) return fail("cancelled");
    if (timedOut) return fail("timeout");
    if (
      typeof error === "object" &&
      error !== null &&
      OWNED_ERRORS.has(error as AssetPortfolioPriceAdapterError)
    ) {
      throw error;
    }
    return fail("transport");
  };
  try {
    const result = await read(controller, () => timedOut);
    if (callerCancelled()) return fail("cancelled");
    return result;
  } catch (error) {
    return classify(error);
  } finally {
    clearTimeout(timer);
    if (options.signal) removeAbortListener(options.signal, onParentAbort);
    controller.abort();
  }
}
