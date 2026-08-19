import { createEvmChain, type EvmChainConfig } from "../../domain/chain";
import {
  createNativeAssetPriceObservation,
  createUnavailableNativeAssetPrice,
  MAX_NATIVE_ASSET_USD_MICRODOLLARS,
  type NativeAssetPriceResult,
} from "../../domain/nativeAssetPrice";

export const DEFI_LLAMA_PRICE_ORIGIN = "https://coins.llama.fi" as const;
export const NATIVE_ASSET_PRICE_TIMEOUT_MS = 10_000;
export const NATIVE_ASSET_PRICE_MAX_RESPONSE_BYTES = 1024 * 1024;

/** Exact built-in native-price identifiers mirrored from desktop Wren. */
export const DEFI_LLAMA_NATIVE_PRICE_IDENTIFIERS: Readonly<
  Partial<Record<EvmChainConfig["id"], string>>
> = Object.freeze({
  "eip155:1": "coingecko:ethereum",
  "eip155:10": "coingecko:ethereum",
  "eip155:100": "coingecko:xdai",
  "eip155:137": "coingecko:polygon-ecosystem-token",
  "eip155:8453": "coingecko:ethereum",
  "eip155:42161": "coingecko:ethereum",
  "eip155:747474": "coingecko:ethereum",
});

const MAX_JSON_DEPTH = 8;
const MAX_JSON_NODES = 128;
const MAX_OBJECT_KEYS = 16;
const MAX_ARRAY_LENGTH = 16;
const MAX_STRING_LENGTH = 256;
const MAX_DATE_MILLISECONDS = 8_640_000_000_000_000;
const ONE_DAY_SECONDS = 24 * 60 * 60;
const QUOTE_KEYS = Object.freeze([
  "price",
  "symbol",
  "timestamp",
  "confidence",
]);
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
const ABORTED_GETTER = Object.getOwnPropertyDescriptor(
  AbortSignal.prototype,
  "aborted",
)?.get;
const ADD_EVENT_LISTENER = EventTarget.prototype.addEventListener;
const REMOVE_EVENT_LISTENER = EventTarget.prototype.removeEventListener;

export type NativeAssetPriceAdapterErrorCode =
  | "invalid-request"
  | "invalid-clock"
  | "cancelled"
  | "timeout"
  | "transport"
  | "http"
  | "body-too-large"
  | "malformed";

/** Coarse by design: URLs, status codes, and remote text never escape. */
export class NativeAssetPriceAdapterError extends Error {
  constructor(readonly code: NativeAssetPriceAdapterErrorCode) {
    super("Native asset price is unavailable");
    this.name = "NativeAssetPriceAdapterError";
  }
}

const OWNED_ADAPTER_ERRORS = new WeakSet<NativeAssetPriceAdapterError>();

export interface NativeAssetPriceReadOptions {
  readonly signal?: AbortSignal;
  readonly nowMs?: () => number;
  /** Test seam only. Production callers must use the fixed global transport. */
  readonly fetch?: typeof fetch;
}

type ExactRecord = Record<string, unknown>;

class BodyReadAborted extends Error {}

function fail(code: NativeAssetPriceAdapterErrorCode): never {
  const error = new NativeAssetPriceAdapterError(code);
  OWNED_ADAPTER_ERRORS.add(error);
  throw error;
}

function captureRecord(
  candidate: unknown,
  maximumKeys = 16,
  code: NativeAssetPriceAdapterErrorCode = "invalid-request",
): ExactRecord {
  if (!candidate || typeof candidate !== "object") {
    return fail(code);
  }
  let prototype: object | null;
  let keys: readonly PropertyKey[];
  try {
    if (Array.isArray(candidate)) return fail(code);
    prototype = Object.getPrototypeOf(candidate) as object | null;
    keys = Reflect.ownKeys(candidate);
  } catch {
    return fail(code);
  }
  if (
    (prototype !== Object.prototype && prototype !== null) ||
    keys.length > maximumKeys ||
    keys.some((key) => typeof key !== "string" || key.length > 64)
  ) {
    return fail(code);
  }
  const result = Object.create(null) as ExactRecord;
  for (const key of keys) {
    let descriptor: PropertyDescriptor | undefined;
    try {
      descriptor = Object.getOwnPropertyDescriptor(candidate, key);
    } catch {
      return fail(code);
    }
    if (!descriptor?.enumerable || !("value" in descriptor)) return fail(code);
    result[key as string] = descriptor.value;
  }
  return result;
}

function requireExactKeys(
  record: ExactRecord,
  expected: readonly string[],
  code: NativeAssetPriceAdapterErrorCode = "invalid-request",
): void {
  const keys = Object.keys(record);
  if (
    keys.length !== expected.length ||
    keys.some((key) => !expected.includes(key))
  ) {
    fail(code);
  }
}

function captureArray(candidate: unknown): readonly unknown[] {
  let prototype: object | null;
  let keys: readonly PropertyKey[];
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
    lengthDescriptor.value < 1 ||
    lengthDescriptor.value > 5
  ) {
    return fail("invalid-request");
  }
  const length = lengthDescriptor.value as number;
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
  const result: unknown[] = [];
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
    result.push(descriptor.value);
  }
  return Object.freeze(result);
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
  const endpoints = captureArray(chain.rpcEndpoints).map(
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
      id: chain.id as string,
      name: chain.name as string,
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
    })
  ) {
    return fail("invalid-request");
  }
  return canonical;
}

function readAbortState(signal: AbortSignal): boolean {
  if (ABORTED_GETTER === undefined) return fail("invalid-request");
  let aborted: unknown;
  try {
    aborted = Reflect.apply(ABORTED_GETTER, signal, []);
  } catch {
    return fail("invalid-request");
  }
  if (typeof aborted !== "boolean") return fail("invalid-request");
  return aborted;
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
    // A cleanup failure cannot revive or expose an already terminal request.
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
  const signal = options.signal;
  let validatedSignal: AbortSignal | undefined;
  if (signal !== undefined) {
    if (!signal || typeof signal !== "object") return fail("invalid-request");
    validatedSignal = signal as AbortSignal;
    readAbortState(validatedSignal);
  }
  const nowMs = options.nowMs ?? Date.now;
  const fetchImpl = options.fetch ?? fetch;
  if (typeof nowMs !== "function" || typeof fetchImpl !== "function") {
    return fail("invalid-request");
  }
  return Object.freeze({
    ...(validatedSignal === undefined ? {} : { signal: validatedSignal }),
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

function assertBoundedJson(value: unknown): void {
  const stack: { value: unknown; depth: number }[] = [{ value, depth: 0 }];
  let nodes = 0;
  while (stack.length > 0) {
    const current = stack.pop();
    if (current === undefined) break;
    nodes += 1;
    if (nodes > MAX_JSON_NODES || current.depth > MAX_JSON_DEPTH) {
      return fail("malformed");
    }
    if (typeof current.value === "string") {
      if (current.value.length > MAX_STRING_LENGTH) return fail("malformed");
      continue;
    }
    if (
      current.value === null ||
      typeof current.value === "boolean" ||
      (typeof current.value === "number" && Number.isFinite(current.value))
    ) {
      continue;
    }
    if (Array.isArray(current.value)) {
      if (current.value.length > MAX_ARRAY_LENGTH) return fail("malformed");
      for (const entry of current.value) {
        stack.push({ value: entry, depth: current.depth + 1 });
      }
      continue;
    }
    if (!current.value || typeof current.value !== "object") {
      return fail("malformed");
    }
    const prototype = Object.getPrototypeOf(current.value);
    if (prototype !== Object.prototype && prototype !== null) {
      return fail("malformed");
    }
    const entries = Object.entries(current.value);
    if (entries.length > MAX_OBJECT_KEYS) return fail("malformed");
    for (const [key, entry] of entries) {
      if (key.length > MAX_STRING_LENGTH) return fail("malformed");
      stack.push({ value: entry, depth: current.depth + 1 });
    }
  }
}

function cancelReaderWithoutWaiting(
  reader: ReadableStreamDefaultReader<Uint8Array>,
): void {
  try {
    void reader.cancel().catch(() => undefined);
  } catch {
    // A hostile stream cannot delay the coarse terminal outcome.
  }
}

function cancelBodyWithoutWaiting(response: Response): void {
  try {
    void response.body?.cancel().catch(() => undefined);
  } catch {
    // A locked or hostile body cannot delay the coarse terminal outcome.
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

async function readBoundedJson(
  response: Response,
  controller: AbortController,
): Promise<unknown> {
  const contentType = response.headers.get("content-type");
  if (
    contentType === null ||
    !/^application\/json(?:\s*;|$)/iu.test(contentType)
  ) {
    return fail("malformed");
  }
  const contentLength = response.headers.get("content-length");
  if (contentLength !== null) {
    if (!/^(?:0|[1-9][0-9]*)$/u.test(contentLength)) {
      return fail("malformed");
    }
    if (Number(contentLength) > NATIVE_ASSET_PRICE_MAX_RESPONSE_BYTES) {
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
      if (size > NATIVE_ASSET_PRICE_MAX_RESPONSE_BYTES) {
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
      // Pending hostile reads remain cancelled.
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
    !Number.isSafeInteger(Math.round(scaled)) ||
    scaled < 0.5
  ) {
    return fail("malformed");
  }
  const result = BigInt(Math.round(scaled));
  if (result > MAX_NATIVE_ASSET_USD_MICRODOLLARS) {
    return fail("malformed");
  }
  return result;
}

function parsePrice(
  payload: unknown,
  identifier: string,
  required: boolean,
): bigint | undefined {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return fail("malformed");
  }
  const root = payload as Record<string, unknown>;
  if (Object.getPrototypeOf(root) !== Object.prototype)
    return fail("malformed");
  if (Object.keys(root).length !== 1 || !Object.hasOwn(root, "coins")) {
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
  const coinKeys = Object.keys(coinRecord);
  if (coinKeys.length === 0 && !required) return undefined;
  if (coinKeys.length !== 1 || coinKeys[0] !== identifier) {
    return fail("malformed");
  }
  const quoteCandidate = coinRecord[identifier];
  if (
    !quoteCandidate ||
    typeof quoteCandidate !== "object" ||
    Array.isArray(quoteCandidate) ||
    Object.getPrototypeOf(quoteCandidate) !== Object.prototype
  ) {
    return fail("malformed");
  }
  const quote = quoteCandidate as Record<string, unknown>;
  const keys = Object.keys(quote);
  if (
    !Object.hasOwn(quote, "price") ||
    keys.length > QUOTE_KEYS.length ||
    keys.some((key) => !QUOTE_KEYS.includes(key))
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
  return priceToMicrodollars(quote.price);
}

function requestUrl(
  path: "current" | `historical/${number}`,
  identifier: string,
) {
  return `${DEFI_LLAMA_PRICE_ORIGIN}/prices/${path}/${identifier}`;
}

async function fetchPayload(
  fetchImpl: typeof fetch,
  url: string,
  controller: AbortController,
): Promise<unknown> {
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
    return payload;
  } finally {
    if (response !== undefined && !consumed) cancelBodyWithoutWaiting(response);
  }
}

/**
 * Reads one fixed-purpose, account-free native-price observation. Unsupported
 * and testnet chains terminate before options or transport are inspected.
 */
export async function readNativeAssetPrice(
  chainCandidate: EvmChainConfig,
  optionsCandidate: NativeAssetPriceReadOptions = {},
): Promise<NativeAssetPriceResult> {
  const chain = revalidateChain(chainCandidate);
  if (chain.testnet) {
    return createUnavailableNativeAssetPrice(chain.id, "testnet");
  }
  const identifier =
    chain.source === "builtin"
      ? DEFI_LLAMA_NATIVE_PRICE_IDENTIFIERS[chain.id]
      : undefined;
  if (identifier === undefined) {
    return createUnavailableNativeAssetPrice(chain.id, "unsupported-chain");
  }

  const options = captureOptions(optionsCandidate);
  const observedAtMs = readTime(options.nowMs);
  const historicalSeconds = Math.floor(observedAtMs / 1_000) - ONE_DAY_SECONDS;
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
  }, NATIVE_ASSET_PRICE_TIMEOUT_MS);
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
      OWNED_ADAPTER_ERRORS.has(error as NativeAssetPriceAdapterError)
    ) {
      throw error;
    }
    return fail("transport");
  };
  try {
    const currentPayload = await fetchPayload(
      options.fetchImpl,
      requestUrl("current", identifier),
      controller,
    );
    if (
      parentCancelled ||
      (options.signal !== undefined && readAbortState(options.signal))
    ) {
      return fail("cancelled");
    }
    if (timedOut) return fail("timeout");
    const currentUsdMicrodollars = parsePrice(currentPayload, identifier, true);
    if (currentUsdMicrodollars === undefined) return fail("malformed");

    const historicalPayload = await fetchPayload(
      options.fetchImpl,
      requestUrl(`historical/${historicalSeconds}`, identifier),
      controller,
    );
    if (
      parentCancelled ||
      (options.signal !== undefined && readAbortState(options.signal))
    ) {
      return fail("cancelled");
    }
    if (timedOut) return fail("timeout");
    const previousUsdMicrodollars = parsePrice(
      historicalPayload,
      identifier,
      false,
    );
    return createNativeAssetPriceObservation({
      chainId: chain.id,
      currentUsdMicrodollars,
      ...(previousUsdMicrodollars === undefined
        ? {}
        : { previousUsdMicrodollars }),
      observedAtMs,
    });
  } catch (error) {
    return classify(error);
  } finally {
    clearTimeout(timer);
    if (options.signal) removeAbortListener(options.signal, onParentAbort);
    controller.abort();
  }
}
