import { createEvmChain, type EvmChainConfig } from "../../domain/chain";
import {
  revalidateErc20AssetDefinition,
  type Erc20AssetDefinition,
} from "../../domain/asset";
import {
  createAssetPortfolioPriceObservation,
  type AssetPortfolioPriceEntryInput,
  type AssetPortfolioPriceObservation,
  type AssetPortfolioPriceUnavailableReason,
} from "../../domain/assetPortfolioPrice";

export const ASSET_PORTFOLIO_PRICE_ORIGIN = "https://coins.llama.fi" as const;
export const ASSET_PORTFOLIO_PRICE_TIMEOUT_MS = 10_000;
export const ASSET_PORTFOLIO_PRICE_MAX_BODY_BYTES = 1024 * 1024;
export const ASSET_PORTFOLIO_PRICE_MAX_TOKENS = 16;
export const ASSET_PORTFOLIO_PRICE_MAX_URL_LENGTH = 2_048;

export const DEFI_LLAMA_PORTFOLIO_CHAINS: Readonly<
  Partial<
    Record<EvmChainConfig["id"], Readonly<{ chain: string; native: string }>>
  >
> = Object.freeze({
  "eip155:1": Object.freeze({
    chain: "ethereum",
    native: "coingecko:ethereum",
  }),
  "eip155:10": Object.freeze({
    chain: "optimism",
    native: "coingecko:ethereum",
  }),
  "eip155:100": Object.freeze({ chain: "xdai", native: "coingecko:xdai" }),
  "eip155:137": Object.freeze({
    chain: "polygon",
    native: "coingecko:polygon-ecosystem-token",
  }),
  "eip155:8453": Object.freeze({
    chain: "base",
    native: "coingecko:ethereum",
  }),
  "eip155:42161": Object.freeze({
    chain: "arbitrum",
    native: "coingecko:ethereum",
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
const OPTION_KEYS = Object.freeze(["signal", "nowMs", "fetch"]);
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
const ADD_EVENT_LISTENER = EventTarget.prototype.addEventListener;
const REMOVE_EVENT_LISTENER = EventTarget.prototype.removeEventListener;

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
  /** Test seam only. Production callers use the fixed global transport. */
  readonly fetch?: typeof fetch;
}

type ExactRecord = Record<string, unknown>;
type ChainPriceConfig = Readonly<{ chain: string; native: string }>;

class BodyReadAborted extends Error {}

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
  if (typeof nowMs !== "function" || typeof fetchImpl !== "function") {
    return fail("invalid-request");
  }
  return Object.freeze({
    ...(signal === undefined ? {} : { signal }),
    nowMs: nowMs as () => number,
    fetchImpl: fetchImpl as typeof fetch,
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

function cancelReaderWithoutWaiting(
  reader: ReadableStreamDefaultReader<Uint8Array>,
): void {
  try {
    void reader.cancel().catch(() => undefined);
  } catch {
    // A hostile stream cannot delay settlement.
  }
}

function cancelBodyWithoutWaiting(response: Response): void {
  try {
    void response.body?.cancel().catch(() => undefined);
  } catch {
    // A hostile or locked body cannot delay settlement.
  }
}

function readChunkWithAbort(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  signal: AbortSignal,
): Promise<ReadableStreamReadResult<Uint8Array>> {
  if (signal.aborted) {
    cancelReaderWithoutWaiting(reader);
    return Promise.reject(new BodyReadAborted());
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (callback: () => void): void => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      callback();
    };
    const onAbort = (): void => {
      cancelReaderWithoutWaiting(reader);
      finish(() => reject(new BodyReadAborted()));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    let read: Promise<ReadableStreamReadResult<Uint8Array>>;
    try {
      read = reader.read();
    } catch (error) {
      finish(() => reject(error));
      return;
    }
    void read.then(
      (result) => finish(() => resolve(result)),
      (error: unknown) => finish(() => reject(error)),
    );
  });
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
  const reader = response.body?.getReader();
  if (reader === undefined) return fail("malformed");
  const chunks: Uint8Array[] = [];
  let size = 0;
  let fullyRead = false;
  try {
    while (true) {
      let next: ReadableStreamReadResult<Uint8Array>;
      try {
        next = await readChunkWithAbort(reader, controller.signal);
      } catch (error) {
        if (error instanceof BodyReadAborted) throw error;
        return fail("transport");
      }
      if (next.done) {
        fullyRead = true;
        break;
      }
      if (!(next.value instanceof Uint8Array)) return fail("malformed");
      size += next.value.byteLength;
      if (size > ASSET_PORTFOLIO_PRICE_MAX_BODY_BYTES) {
        controller.abort();
        return fail("body-too-large");
      }
      chunks.push(next.value);
    }
  } finally {
    if (!fullyRead) cancelReaderWithoutWaiting(reader);
    try {
      reader.releaseLock();
    } catch {
      // Cancelled hostile reads remain terminal.
    }
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return fail("malformed");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return fail("malformed");
  }
  assertBoundedJson(parsed);
  return parsed;
}

function priceToMicrodollars(candidate: unknown): bigint {
  if (typeof candidate !== "number" || !Number.isFinite(candidate)) {
    return fail("malformed");
  }
  const scaled = candidate * 1_000_000;
  if (
    candidate <= 0 ||
    scaled < 0.5 ||
    !Number.isSafeInteger(Math.round(scaled))
  ) {
    return fail("malformed");
  }
  const result = BigInt(Math.round(scaled));
  if (result > MAX_USD_MICRODOLLARS) return fail("malformed");
  return result;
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
    result.set(key, priceToMicrodollars(quote.price));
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
    if (response !== undefined && !consumed) cancelBodyWithoutWaiting(response);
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
  const identifiers = [
    supportedConfig.native,
    ...tokens.map(
      (token) =>
        `${supportedConfig.chain}:${token.contractAddress.toLowerCase()}`,
    ),
  ];
  const requested = new Set(identifiers);
  if (requested.size !== identifiers.length) return fail("invalid-request");
  const options = captureOptions(optionsCandidate);
  const observedAtMs = readTime(options.nowMs);
  const historicalSeconds = Math.floor(observedAtMs / 1_000) - ONE_DAY_SECONDS;
  const currentUrl = requestUrl("current", identifiers);
  const historicalUrl = requestUrl(
    `historical/${historicalSeconds}`,
    identifiers,
  );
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
  const classify = (error: unknown): never => {
    if (
      parentCancelled ||
      (options.signal !== undefined && readAbortState(options.signal))
    ) {
      return fail("cancelled");
    }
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
    const [current, historical] = await Promise.all([
      fetchQuotes(options.fetchImpl, currentUrl, controller, requested),
      fetchQuotes(options.fetchImpl, historicalUrl, controller, requested),
    ]);
    if (
      parentCancelled ||
      (options.signal !== undefined && readAbortState(options.signal))
    ) {
      return fail("cancelled");
    }
    if (timedOut) return fail("timeout");
    const entries: AssetPortfolioPriceEntryInput[] = identifiers.map(
      (identifier, index) => {
        const currentPrice = current.get(identifier);
        const assetId =
          index === 0 ? `${chain.id}/native` : tokens[index - 1]?.assetId;
        if (assetId === undefined) return fail("invalid-request");
        const kind = index === 0 ? "native" : "erc20";
        return currentPrice === undefined
          ? { assetId, kind, phase: "missing" }
          : {
              assetId,
              kind,
              phase: "priced",
              currentUsdMicrodollars: currentPrice,
              previousUsdMicrodollars: historical.get(identifier) ?? null,
            };
      },
    );
    return createAssetPortfolioPriceObservation({
      chainId: chain.id,
      observedAtMs,
      entries,
    });
  } catch (error) {
    return classify(error);
  } finally {
    clearTimeout(timer);
    if (options.signal) removeAbortListener(options.signal, onParentAbort);
    controller.abort();
  }
}
