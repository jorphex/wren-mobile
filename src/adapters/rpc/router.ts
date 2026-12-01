import type {
  RpcEndpoint,
  RpcEndpointHealth,
  RpcFetch,
  RpcPort,
  RpcReadSession,
  RpcReadSessionOptions,
  RpcReferenceBlock,
  RpcRouterOptions,
  RpcTransport,
} from "../../ports/rpc";
import {
  canonicalizeEip155ChainId,
  canonicalizeHttpsUrl,
} from "../../domain/chain";
import { keccak256, toUtf8Bytes } from "ethers";
import { recordRpcHealthEvidence } from "../../domain/rpcHealthEvidence";
import {
  matchesRpcReferenceBlock,
  parseRpcQuantity,
  parseRpcReferenceBlock,
} from "../../domain/rpcEvidence";

const DEFAULT_TIMEOUT_MS = 5_000;
const DEFAULT_READ_SESSION_TIMEOUT_MS = 30_000;
const MAX_BODY_BYTES = 64 * 1024;
const MAX_ACTIVITY_RESPONSE_BYTES = 4 * 1024 * 1024;
const MAX_REQUEST_BYTES = 64 * 1024;
const MAX_TRANSACTION_REQUEST_BYTES = 128 * 1024;
const MAX_ENDPOINTS = 5;
const MAX_ENDPOINT_ID_BYTES = 64;
const MAX_ENDPOINT_URL_BYTES = 2_048;
const MAX_JSON_NODES = 4_096;
const MAX_ID = Number.MAX_SAFE_INTEGER;
const MAX_READ_SESSION_CALLS = 16;
const MAX_EXTENDED_READ_SESSION_CALLS = 17;
const MAX_READ_SESSION_METHODS = 16;
const MAX_UINT256 = (1n << 256n) - 1n;
const UNPRIVILEGED_RPC_METHODS: ReadonlySet<string> = new Set([
  "eth_blockNumber",
  "eth_call",
  "eth_chainId",
  "eth_estimateGas",
  "eth_feeHistory",
  "eth_getBalance",
  "eth_getBlockByHash",
  "eth_getBlockByNumber",
  "eth_getCode",
  "eth_getLogs",
  "eth_getTransactionByHash",
  "eth_getTransactionCount",
  "eth_getTransactionReceipt",
  "eth_simulateV1",
]);

const REQUEST_HEADERS = Object.freeze({
  "content-type": "application/json",
});

export type RpcFailureCode =
  | "configuration"
  | "timeout"
  | "transport"
  | "http"
  | "body-too-large"
  | "malformed"
  | "wrong-chain"
  | "unavailable"
  | "method-unsupported"
  | "remote-error";

/** Deliberately coarse: URL and remote error text never cross this boundary. */
export class RpcAdapterError extends Error {
  readonly code: RpcFailureCode;

  constructor(code: RpcFailureCode) {
    super("RPC request failed");
    this.name = "RpcAdapterError";
    this.code = code;
  }
}

interface EndpointState {
  readonly endpoint: RpcEndpoint;
  status: RpcEndpointHealth["status"];
  latencyMs: number | null;
}

interface JsonRpcSuccess {
  readonly jsonrpc: "2.0";
  readonly id: string | number | null;
  readonly result: unknown;
}

interface JsonRpcErrorObject {
  readonly code: number;
  readonly message: string;
  readonly data?: unknown;
}

interface JsonRpcErrorResponse {
  readonly jsonrpc: "2.0";
  readonly id: string | number | null;
  readonly error: JsonRpcErrorObject;
}

type JsonRpcResponse = JsonRpcSuccess | JsonRpcErrorResponse;
type JsonRpcId = string | number;

interface ReadSessionState {
  readonly endpoint: EndpointState;
  readonly allowedMethods: ReadonlySet<string>;
  readonly maxCalls: number;
  readonly allowSimulationFallback: boolean;
  readonly generation: number;
  readonly deadlineAt: number;
  readonly controllers: Set<AbortController>;
  timer: ReturnType<typeof setTimeout> | undefined;
  calls: number;
  closed: boolean;
  timedOut: boolean;
}

const defaultTransport: RpcTransport = {
  fetch: (url, init) => fetch(url, init),
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

interface JsonBudget {
  bytes: number;
  nodes: number;
  readonly limit: number;
}

function requestByteLimit(method: string): number {
  // A single 48 KiB payload is hex-encoded in transaction and L1 fee calls.
  return method === "eth_call" ||
    method === "eth_estimateGas" ||
    method === "eth_simulateV1"
    ? MAX_TRANSACTION_REQUEST_BYTES
    : MAX_REQUEST_BYTES;
}

function isBoundedJsonValue(
  value: unknown,
  budget: JsonBudget,
  ancestors = new Set<unknown>(),
  depth = 0,
): boolean {
  if (depth > 64) return false;
  budget.nodes += 1;
  if (budget.nodes > MAX_JSON_NODES) return false;
  if (value === null || typeof value === "boolean") {
    budget.bytes += 5;
    return budget.bytes <= budget.limit;
  }
  if (typeof value === "string") {
    if (value.length > budget.limit) return false;
    budget.bytes += utf8ByteLength(value, "configuration") + 2;
    return budget.bytes <= budget.limit;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    budget.bytes += 32;
    return budget.bytes <= budget.limit;
  }
  if (typeof value !== "object" || ancestors.has(value)) return false;
  ancestors.add(value);
  let valid: boolean;
  if (Array.isArray(value)) {
    budget.bytes += 2 + value.length;
    valid =
      budget.bytes <= budget.limit &&
      value.every((entry) =>
        isBoundedJsonValue(entry, budget, ancestors, depth + 1),
      );
  } else {
    try {
      const prototype = Object.getPrototypeOf(value);
      if (prototype !== Object.prototype && prototype !== null) {
        ancestors.delete(value);
        return false;
      }
      budget.bytes += 2;
      valid = budget.bytes <= budget.limit;
      for (const key in value) {
        if (!Object.prototype.hasOwnProperty.call(value, key)) continue;
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        if (!descriptor?.enumerable) continue;
        if (!("value" in descriptor)) {
          valid = false;
          break;
        }
        if (key === "__proto__" || key.length > budget.limit) {
          valid = false;
          break;
        }
        budget.bytes += utf8ByteLength(key, "configuration") + 4;
        if (
          budget.bytes > budget.limit ||
          !isBoundedJsonValue(descriptor.value, budget, ancestors, depth + 1)
        ) {
          valid = false;
          break;
        }
      }
    } catch {
      ancestors.delete(value);
      return false;
    }
  }
  ancestors.delete(value);
  return valid;
}

function utf8ByteLength(value: string, code: RpcFailureCode): number {
  if (typeof TextEncoder !== "function") throw new RpcAdapterError(code);
  try {
    return new TextEncoder().encode(value).byteLength;
  } catch {
    throw new RpcAdapterError(code);
  }
}

function serializeJson(
  value: unknown,
  code: RpcFailureCode,
  limit: number,
): string {
  try {
    if (!isBoundedJsonValue(value, { bytes: 0, nodes: 0, limit }))
      throw new RpcAdapterError(code);
  } catch (error) {
    if (error instanceof RpcAdapterError) throw error;
    throw new RpcAdapterError(code);
  }
  let serialized: string | undefined;
  try {
    serialized = JSON.stringify(value);
  } catch {
    throw new RpcAdapterError(code);
  }
  if (!serialized || utf8ByteLength(serialized, code) > limit) {
    throw new RpcAdapterError(code);
  }
  return serialized;
}

function parseConfiguredChainId(chainId: string): bigint {
  try {
    const canonical = canonicalizeEip155ChainId(chainId);
    const parsed = BigInt(canonical.slice("eip155:".length));
    if (parsed > MAX_UINT256) throw new RpcAdapterError("configuration");
    return parsed;
  } catch {
    throw new RpcAdapterError("configuration");
  }
}

function validateEndpoint(endpoint: RpcEndpoint): RpcEndpoint {
  if (
    !isRecord(endpoint) ||
    typeof endpoint.id !== "string" ||
    endpoint.id.length === 0 ||
    endpoint.id.length > MAX_ENDPOINT_ID_BYTES ||
    utf8ByteLength(endpoint.id, "configuration") > MAX_ENDPOINT_ID_BYTES ||
    !/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(endpoint.id) ||
    typeof endpoint.url !== "string" ||
    endpoint.url.length > MAX_ENDPOINT_URL_BYTES ||
    (endpoint.enabled !== undefined && typeof endpoint.enabled !== "boolean") ||
    endpoint.url !== endpoint.url.trim() ||
    utf8ByteLength(endpoint.url, "configuration") > MAX_ENDPOINT_URL_BYTES
  ) {
    throw new RpcAdapterError("configuration");
  }
  try {
    return { ...endpoint, url: canonicalizeHttpsUrl(endpoint.url) };
  } catch {
    throw new RpcAdapterError("configuration");
  }
}

interface CanonicalRpcConfig {
  readonly chainId: string;
  readonly expectedChainId: bigint;
  readonly endpoints: readonly Readonly<Required<RpcEndpoint>>[];
}

function canonicalizeRpcConfig(
  options: Pick<RpcRouterOptions, "chainId" | "endpoints">,
): CanonicalRpcConfig {
  let chainId: string;
  try {
    chainId = canonicalizeEip155ChainId(options.chainId);
  } catch {
    throw new RpcAdapterError("configuration");
  }
  const expectedChainId = parseConfiguredChainId(chainId);
  if (
    !Array.isArray(options.endpoints) ||
    options.endpoints.length === 0 ||
    options.endpoints.length > MAX_ENDPOINTS
  ) {
    throw new RpcAdapterError("configuration");
  }
  const ids = new Set<string>();
  const urls = new Set<string>();
  let enabledCount = 0;
  const endpoints = options.endpoints.map((endpoint) => {
    const normalized = validateEndpoint(endpoint);
    if (ids.has(normalized.id) || urls.has(normalized.url)) {
      throw new RpcAdapterError("configuration");
    }
    ids.add(normalized.id);
    urls.add(normalized.url);
    if (normalized.enabled !== false) enabledCount += 1;
    return Object.freeze({
      id: normalized.id,
      url: normalized.url,
      enabled: normalized.enabled !== false,
    });
  });
  if (enabledCount === 0) throw new RpcAdapterError("configuration");
  return Object.freeze({
    chainId,
    expectedChainId,
    endpoints: Object.freeze(endpoints),
  });
}

/** Derive the opaque identity used to bind reads to an exact RPC configuration. */
export function computeRpcConfigFingerprint(
  options: Pick<RpcRouterOptions, "chainId" | "endpoints">,
): string {
  return fingerprint(canonicalizeRpcConfig(options));
}

function fingerprint({ chainId, endpoints }: CanonicalRpcConfig): string {
  return keccak256(toUtf8Bytes(JSON.stringify({ chainId, endpoints })));
}

function validateReadSessionMethods(
  allowedMethods: readonly string[],
): ReadonlySet<string> {
  if (
    !Array.isArray(allowedMethods) ||
    allowedMethods.length === 0 ||
    allowedMethods.length > MAX_READ_SESSION_METHODS
  ) {
    throw new RpcAdapterError("configuration");
  }
  const methods = new Set<string>();
  for (const method of allowedMethods) {
    if (!UNPRIVILEGED_RPC_METHODS.has(method) || methods.has(method)) {
      throw new RpcAdapterError("configuration");
    }
    methods.add(method);
  }
  return methods;
}

function sameJsonRpcId(left: unknown, right: string | number): boolean {
  if (typeof left !== "string" && typeof left !== "number" && left !== null) {
    return false;
  }
  if (typeof left === "number" && !Number.isSafeInteger(left)) return false;
  return left === right;
}

function validateJsonRpcResponse(
  value: unknown,
  expectedId: JsonRpcId,
): JsonRpcResponse {
  if (!isRecord(value) || value.jsonrpc !== "2.0") {
    throw new RpcAdapterError("malformed");
  }
  if (
    !Object.prototype.hasOwnProperty.call(value, "id") ||
    !sameJsonRpcId(value.id, expectedId)
  ) {
    throw new RpcAdapterError("malformed");
  }
  const hasResult = Object.prototype.hasOwnProperty.call(value, "result");
  const hasError = Object.prototype.hasOwnProperty.call(value, "error");
  if (hasResult === hasError) throw new RpcAdapterError("malformed");
  if (hasResult) {
    return {
      jsonrpc: "2.0",
      id: value.id as string | number | null,
      result: value.result,
    };
  }

  if (!isRecord(value.error)) throw new RpcAdapterError("malformed");
  if (
    typeof value.error.code !== "number" ||
    !Number.isSafeInteger(value.error.code) ||
    typeof value.error.message !== "string" ||
    value.error.message.length > 1024
  ) {
    throw new RpcAdapterError("malformed");
  }
  const error: JsonRpcErrorObject = {
    code: value.error.code,
    message: value.error.message,
    ...(Object.prototype.hasOwnProperty.call(value.error, "data")
      ? { data: value.error.data }
      : {}),
  };
  return {
    jsonrpc: "2.0",
    id: value.id as string | number | null,
    error,
  };
}

function canonicalChainHex(value: unknown): bigint {
  try {
    const chainId = parseRpcQuantity(value);
    if (chainId > 0n) return chainId;
  } catch {
    // Noncanonical provider quantities and zero both fail the chain probe.
  }
  throw new RpcAdapterError("malformed");
}

function responseIsOk(response: Response): boolean {
  if (typeof response.ok === "boolean") return response.ok;
  return response.status >= 200 && response.status < 300;
}

function contentLength(response: Response, limit: number): number | null {
  const value = response.headers?.get("content-length");
  if (value === null || value === undefined || value === "") return null;
  if (!/^[0-9]+$/.test(value)) throw new RpcAdapterError("body-too-large");
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed > limit) {
    throw new RpcAdapterError("body-too-large");
  }
  return parsed;
}

async function readBoundedBody(
  response: Response,
  limit: number,
): Promise<string> {
  contentLength(response, limit);
  const body = response.body;
  // Content-Length is only a precheck. It is not trusted as a bound for text(),
  // so environments without a readable stream fail closed.
  if (!body) throw new RpcAdapterError("body-too-large");

  let reader: ReadableStreamDefaultReader<Uint8Array>;
  try {
    reader = body.getReader();
  } catch {
    throw new RpcAdapterError("body-too-large");
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      const chunk = next.value;
      if (!(chunk instanceof Uint8Array) || total + chunk.byteLength > limit) {
        throw new RpcAdapterError("body-too-large");
      }
      total += chunk.byteLength;
      chunks.push(chunk);
    }
  } catch (error) {
    if (error instanceof RpcAdapterError && error.code === "body-too-large") {
      try {
        await reader.cancel();
      } catch {
        // The body is already being discarded; cancellation is best effort.
      }
    }
    if (error instanceof RpcAdapterError) throw error;
    throw new RpcAdapterError("transport");
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Releasing an already-closed native reader is harmless.
    }
  }

  try {
    const joined = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      joined.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return new TextDecoder("utf-8", { fatal: true }).decode(joined);
  } catch {
    throw new RpcAdapterError("malformed");
  }
}

export class RpcRouter implements RpcPort {
  private readonly chainId: string;
  private readonly configFingerprint: string;
  private readonly expectedChainId: bigint;
  private readonly transport: RpcTransport;
  private readonly timeoutMs: number;
  private readonly readSessionTimeoutMs: number;
  private readonly states: EndpointState[];
  private requestId = 0;
  private readSessionRequestId = 0;
  private hasProbed = false;
  private probing:
    | {
        readonly generation: number;
        readonly promise: Promise<readonly RpcEndpointHealth[]>;
      }
    | undefined;
  private cancellationGeneration = 0;
  private readonly activeControllers = new Set<AbortController>();
  private readonly activeReadSessions = new Set<ReadSessionState>();

  private readonly activityHistoryReads: boolean;

  constructor(
    options: RpcRouterOptions & { readonly activityHistoryReads?: boolean },
  ) {
    this.activityHistoryReads = options.activityHistoryReads === true;
    const canonicalConfig = canonicalizeRpcConfig(options);
    this.chainId = canonicalConfig.chainId;
    this.expectedChainId = canonicalConfig.expectedChainId;
    this.configFingerprint = fingerprint(canonicalConfig);
    this.transport =
      typeof options.transport === "function"
        ? { fetch: options.transport as RpcFetch }
        : (options.transport ?? defaultTransport);
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.readSessionTimeoutMs =
      options.readSessionTimeoutMs ?? DEFAULT_READ_SESSION_TIMEOUT_MS;
    if (
      !Number.isFinite(this.timeoutMs) ||
      this.timeoutMs <= 0 ||
      this.timeoutMs > 60_000
    ) {
      throw new RpcAdapterError("configuration");
    }
    if (
      !Number.isFinite(this.readSessionTimeoutMs) ||
      this.readSessionTimeoutMs <= 0 ||
      this.readSessionTimeoutMs > 60_000
    ) {
      throw new RpcAdapterError("configuration");
    }
    this.states = canonicalConfig.endpoints.map((endpoint) => {
      return {
        endpoint,
        status: endpoint.enabled === false ? "disabled" : "unknown",
        latencyMs: null,
      };
    });
  }

  getHealth(): readonly RpcEndpointHealth[] {
    return Object.freeze(
      this.states.map(({ endpoint, status, latencyMs }) =>
        Object.freeze({ id: endpoint.id, status, latencyMs }),
      ),
    );
  }

  getChainId(): string {
    return this.chainId;
  }

  getConfigFingerprint(): string {
    return this.configFingerprint;
  }

  getActiveEndpointId(): string | null {
    return (
      this.states.find((state) => state.status === "active")?.endpoint.id ??
      null
    );
  }

  cancelPending(): void {
    this.cancellationGeneration += 1;
    for (const session of [...this.activeReadSessions]) {
      this.closeReadSession(session, false);
    }
    for (const controller of this.activeControllers) controller.abort();
    this.activeControllers.clear();
  }

  async openReadSession(
    allowedMethods: readonly string[],
    options?: RpcReadSessionOptions,
  ): Promise<RpcReadSession> {
    return this.openReadSessionForWork(
      allowedMethods,
      options,
      this.cancellationGeneration,
    );
  }

  async runReadSession<Result>(
    allowedMethods: readonly string[],
    options: RpcReadSessionOptions,
    read: (session: RpcReadSession) => Promise<Result>,
  ): Promise<Result> {
    const generation = this.cancellationGeneration;
    const deadlineAt = Date.now() + this.readSessionTimeoutMs;
    const attempted = new Set<string>();
    for (;;) {
      const session = await this.openReadSessionForWork(
        allowedMethods,
        options,
        generation,
        deadlineAt,
        attempted,
      );
      try {
        const result = await read(session);
        if (generation !== this.cancellationGeneration)
          throw new RpcAdapterError("unavailable");
        if (Date.now() >= deadlineAt) throw new RpcAdapterError("timeout");
        return result;
      } catch (error) {
        if (
          !options.referenceBlock ||
          !(error instanceof RpcAdapterError) ||
          error.code !== "method-unsupported" ||
          !this.states.some(
            ({ endpoint }) =>
              endpoint.enabled !== false && !attempted.has(endpoint.id),
          )
        )
          throw error;
      } finally {
        session.close();
      }
    }
  }

  async requestSimulationPreview(
    endpointId: string,
    params: readonly unknown[],
    timeoutMs: number,
  ): Promise<unknown> {
    const endpoint = this.states.find(
      ({ endpoint, status }) =>
        endpoint.id === endpointId &&
        endpoint.enabled !== false &&
        (status === "active" || status === "standby"),
    );
    if (!endpoint || !Number.isSafeInteger(timeoutMs) || timeoutMs <= 0)
      return undefined;
    const generation = this.cancellationGeneration;
    try {
      const method = "eth_simulateV1";
      validateParams(method, params);
      const id = this.nextReadSessionRequestId();
      const decoded = await this.sendAndDecode(
        endpoint,
        encodeRequest(method, params, id),
        id,
        undefined,
        Math.min(this.timeoutMs, timeoutMs),
      );
      if (generation === this.cancellationGeneration && "result" in decoded)
        return decoded.result;
    } catch {
      // This read owns no signing evidence or endpoint health.
    }
    return undefined;
  }

  private async openReadSessionForWork(
    allowedMethods: readonly string[],
    options: RpcReadSessionOptions | undefined,
    generation: number,
    deadlineAt?: number,
    attempted?: Set<string>,
  ): Promise<RpcReadSession> {
    const methods = validateReadSessionMethods(allowedMethods);
    const maxCalls = options?.maxCalls ?? MAX_READ_SESSION_CALLS;
    const allowSimulationFallback = options?.allowSimulationFallback === true;
    if (
      !Number.isInteger(maxCalls) ||
      maxCalls < 1 ||
      maxCalls >
        MAX_EXTENDED_READ_SESSION_CALLS + (allowSimulationFallback ? 1 : 0)
    ) {
      throw new RpcAdapterError("configuration");
    }
    let reference: RpcReferenceBlock | undefined;
    if (options?.referenceBlock !== undefined) {
      try {
        reference = parseRpcReferenceBlock(
          options.referenceBlock.number,
          options.referenceBlock.hash,
        );
      } catch {
        throw new RpcAdapterError("configuration");
      }
    }
    if (
      !reference &&
      (!this.hasProbed || this.getActiveEndpointId() === null)
    ) {
      await this.probe();
    }
    const endpoints = this.states.filter(
      (state) =>
        state.endpoint.enabled !== false &&
        !attempted?.has(state.endpoint.id) &&
        (reference !== undefined || state.status === "active"),
    );
    if (typeof AbortController !== "function") {
      throw new RpcAdapterError("unavailable");
    }
    deadlineAt ??= Date.now() + this.readSessionTimeoutMs;
    let failure = new RpcAdapterError("unavailable");
    for (const endpoint of endpoints) {
      if (generation !== this.cancellationGeneration)
        throw new RpcAdapterError("unavailable");
      if (Date.now() >= deadlineAt) throw new RpcAdapterError("timeout");
      attempted?.add(endpoint.endpoint.id);
      try {
        return await this.openPinnedReadSession(
          {
            endpoint,
            allowedMethods: methods,
            maxCalls,
            allowSimulationFallback,
            generation,
            deadlineAt,
            controllers: new Set(),
            timer: undefined,
            calls: 0,
            closed: false,
            timedOut: false,
          },
          reference,
        );
      } catch (error) {
        if (!reference || !(error instanceof RpcAdapterError)) throw error;
        failure = error;
      }
    }
    throw failure;
  }

  private async openPinnedReadSession(
    state: ReadSessionState,
    reference: RpcReferenceBlock | undefined,
  ): Promise<RpcReadSession> {
    state.timer = setTimeout(
      () => {
        state.timedOut = true;
        this.closeReadSession(state, true);
      },
      Math.max(0, state.deadlineAt - Date.now()),
    );
    this.activeReadSessions.add(state);

    try {
      const chainId = await this.requestWithinReadSession(
        state,
        "eth_chainId",
        [],
        false,
      );
      if (canonicalChainHex(chainId) !== this.expectedChainId) {
        throw new RpcAdapterError("wrong-chain");
      }
      if (reference) {
        const block = await this.requestWithinReadSession(
          state,
          "eth_getBlockByNumber",
          [reference.number, false],
          false,
        );
        if (!matchesRpcReferenceBlock(block, reference)) {
          throw new RpcAdapterError("wrong-chain");
        }
      }
      this.assertReadSessionOpen(state);
    } catch (error) {
      if (
        !(error instanceof RpcAdapterError) ||
        (error.code !== "unavailable" && error.code !== "configuration")
      ) {
        this.markFailure(state.endpoint, Date.now());
      }
      this.closeReadSession(state, state.timedOut);
      if (error instanceof RpcAdapterError) throw error;
      throw new RpcAdapterError("unavailable");
    }

    return Object.freeze({
      endpointId: state.endpoint.endpoint.id,
      request: (method: string, params?: unknown) =>
        this.requestWithinReadSession(state, method, params, true),
      close: () => this.closeReadSession(state, false),
    });
  }

  async probe(): Promise<readonly RpcEndpointHealth[]> {
    const generation = this.cancellationGeneration;
    if (this.probing?.generation === generation) return this.probing.promise;
    const promise = this.probeSequentially().finally(() => {
      if (this.probing?.promise === promise) this.probing = undefined;
    });
    this.probing = { generation, promise };
    return promise;
  }

  private async probeSequentially(): Promise<readonly RpcEndpointHealth[]> {
    const generation = this.cancellationGeneration;
    this.hasProbed = true;
    for (const state of this.states) {
      if (state.endpoint.enabled === false) continue;
      state.status = "unknown";
      state.latencyMs = null;
    }
    const probeBody = encodeRequest("eth_chainId", undefined, 1);
    let firstHealthy = false;
    for (const state of this.states) {
      if (generation !== this.cancellationGeneration) break;
      if (state.endpoint.enabled === false) continue;
      const startedAt = Date.now();
      try {
        const result = await this.sendAndDecode(state, probeBody, 1);
        if (generation !== this.cancellationGeneration) break;
        if ("error" in result) throw new RpcAdapterError("malformed");
        if (canonicalChainHex(result.result) !== this.expectedChainId) {
          throw new RpcAdapterError("wrong-chain");
        }
        state.status = firstHealthy ? "standby" : "active";
        state.latencyMs = Math.max(0, Date.now() - startedAt);
        firstHealthy = true;
      } catch (error) {
        if (generation !== this.cancellationGeneration) break;
        if (error instanceof RpcAdapterError && error.code === "wrong-chain") {
          state.status = "wrong-network";
          state.latencyMs = Math.max(0, Date.now() - startedAt);
        } else {
          this.markFailure(state, startedAt);
        }
      }
    }
    this.publishHealthEvidence();
    return this.getHealth();
  }

  async request(method: string, params?: unknown): Promise<unknown> {
    const generation = this.cancellationGeneration;
    const blockReceipts =
      this.activityHistoryReads && method === "eth_getBlockReceipts";
    if (!UNPRIVILEGED_RPC_METHODS.has(method) && !blockReceipts) {
      throw new RpcAdapterError("configuration");
    }
    const responseLimit =
      blockReceipts ||
      (this.activityHistoryReads &&
        method === "eth_getBlockByNumber" &&
        Array.isArray(params) &&
        params[1] === true)
        ? MAX_ACTIVITY_RESPONSE_BYTES
        : MAX_BODY_BYTES;
    validateParams(method, params);
    const requestId = this.nextRequestId();
    const body = encodeRequest(method, params, requestId);
    if (!this.hasProbed || this.getActiveEndpointId() === null)
      await this.probe();
    if (generation !== this.cancellationGeneration) {
      throw new RpcAdapterError("unavailable");
    }

    const candidates = this.states
      .filter(
        (state) =>
          state.endpoint.enabled !== false &&
          (state.status === "active" || state.status === "standby"),
      )
      .sort(
        (left, right) =>
          Number(right.status === "active") - Number(left.status === "active"),
      );
    for (const state of candidates) {
      if (generation !== this.cancellationGeneration) {
        throw new RpcAdapterError("unavailable");
      }
      const startedAt = Date.now();
      try {
        const decoded = await this.sendAndDecode(
          state,
          body,
          requestId,
          undefined,
          this.timeoutMs,
          responseLimit,
        );
        if ("error" in decoded) {
          // A valid JSON-RPC application error proves the endpoint is usable.
          this.markHealthy(state, startedAt);
          throw new RpcAdapterError(
            decoded.error.code === -32601
              ? "method-unsupported"
              : "remote-error",
          );
        }
        this.markHealthy(state, startedAt);
        return decoded.result;
      } catch (error) {
        if (generation !== this.cancellationGeneration) {
          throw new RpcAdapterError("unavailable");
        }
        if (
          error instanceof RpcAdapterError &&
          (error.code === "remote-error" || error.code === "method-unsupported")
        )
          throw error;
        this.markFailure(state, startedAt);
      }
    }
    throw new RpcAdapterError("unavailable");
  }

  private nextRequestId(): number {
    this.requestId = this.requestId >= MAX_ID ? 1 : this.requestId + 1;
    return this.requestId;
  }

  private nextReadSessionRequestId(): string {
    if (this.readSessionRequestId >= MAX_ID) {
      throw new RpcAdapterError("unavailable");
    }
    this.readSessionRequestId += 1;
    return `read-${this.readSessionRequestId}`;
  }

  private async requestWithinReadSession(
    state: ReadSessionState,
    method: string,
    params: unknown,
    countCall: boolean,
  ): Promise<unknown> {
    try {
      this.assertReadSessionOpen(state);
      if (countCall) {
        if (!state.allowedMethods.has(method)) {
          throw new RpcAdapterError("configuration");
        }
        if (state.calls >= state.maxCalls) {
          throw new RpcAdapterError("unavailable");
        }
        state.calls += 1;
      }
      const requestId = this.nextReadSessionRequestId();
      validateParams(method, params);
      const body = encodeRequest(method, params, requestId);
      const startedAt = Date.now();
      const decoded = await this.sendAndDecode(
        state.endpoint,
        body,
        requestId,
        state,
      );
      // AbortSignal is advisory: reject a late transport result after close,
      // peer failure, deadline, or router-wide cancellation.
      this.assertReadSessionOpen(state);
      if ("error" in decoded) {
        this.markHealthy(state.endpoint, startedAt);
        throw new RpcAdapterError(
          decoded.error.code === -32601 ? "method-unsupported" : "remote-error",
        );
      }
      this.markHealthy(state.endpoint, startedAt);
      return decoded.result;
    } catch (error) {
      const failure = state.closed
        ? new RpcAdapterError(state.timedOut ? "timeout" : "unavailable")
        : error instanceof RpcAdapterError
          ? error
          : new RpcAdapterError("unavailable");
      if (
        failure.code !== "remote-error" &&
        failure.code !== "method-unsupported" &&
        failure.code !== "configuration" &&
        failure.code !== "unavailable"
      ) {
        this.markFailure(state.endpoint, Date.now());
      }
      if (
        !state.allowSimulationFallback ||
        method !== "eth_simulateV1" ||
        failure.code !== "method-unsupported"
      )
        this.closeReadSession(state, state.timedOut);
      throw failure;
    }
  }

  private assertReadSessionOpen(state: ReadSessionState): void {
    if (state.closed || state.generation !== this.cancellationGeneration) {
      throw new RpcAdapterError(state.timedOut ? "timeout" : "unavailable");
    }
    if (Date.now() >= state.deadlineAt) {
      state.timedOut = true;
      throw new RpcAdapterError("timeout");
    }
  }

  private closeReadSession(state: ReadSessionState, timedOut: boolean): void {
    if (timedOut) state.timedOut = true;
    if (state.closed) return;
    state.closed = true;
    if (state.timer !== undefined) clearTimeout(state.timer);
    state.timer = undefined;
    for (const controller of state.controllers) controller.abort();
    state.controllers.clear();
    this.activeReadSessions.delete(state);
  }

  private async sendAndDecode(
    state: EndpointState,
    body: string,
    requestId: JsonRpcId,
    readSession?: ReadSessionState,
    timeoutMs = this.timeoutMs,
    responseLimit = MAX_BODY_BYTES,
  ): Promise<JsonRpcResponse> {
    if (typeof AbortController !== "function") {
      throw new RpcAdapterError("unavailable");
    }
    const controller = new AbortController();
    this.activeControllers.add(controller);
    readSession?.controllers.add(controller);
    if (readSession?.closed) controller.abort();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;
    const init: RequestInit = {
      method: "POST",
      headers: REQUEST_HEADERS,
      body,
      credentials: "omit",
      redirect: "error",
      signal: controller.signal,
    };
    const operation = this.transport
      .fetch(state.endpoint.url, init)
      .then(async (response) => {
        if (!responseIsOk(response)) throw new RpcAdapterError("http");
        return this.decodeResponse(response, requestId, responseLimit);
      });
    const timeoutPromise = new Promise<JsonRpcResponse>((_, reject) => {
      timer = setTimeout(
        () => {
          timedOut = true;
          controller.abort();
          reject(new RpcAdapterError("timeout"));
        },
        readSession === undefined
          ? timeoutMs
          : Math.max(
              0,
              Math.min(timeoutMs, readSession.deadlineAt - Date.now()),
            ),
      );
    });
    try {
      return await Promise.race([operation, timeoutPromise]);
    } catch (error) {
      if (error instanceof RpcAdapterError) throw error;
      throw new RpcAdapterError(timedOut ? "timeout" : "transport");
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      this.activeControllers.delete(controller);
      readSession?.controllers.delete(controller);
      // Ensure a transport or body stream which ignores AbortSignal cannot
      // produce an unhandled rejection after the deadline wins the race.
      void operation.catch(() => undefined);
    }
  }

  private async decodeResponse(
    response: Response,
    id: JsonRpcId,
    limit: number,
  ): Promise<JsonRpcResponse> {
    const text = await readBoundedBody(response, limit);
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      throw new RpcAdapterError("malformed");
    }
    return validateJsonRpcResponse(value, id);
  }

  private markHealthy(state: EndpointState, startedAt: number): void {
    state.latencyMs = Math.max(0, Date.now() - startedAt);
    if (state.status !== "active") {
      state.status = this.getActiveEndpointId() === null ? "active" : "standby";
    }
    this.publishHealthEvidence();
  }

  private markFailure(state: EndpointState, startedAt: number): void {
    state.status = "failed";
    state.latencyMs = Math.max(0, Date.now() - startedAt);
    this.publishHealthEvidence();
  }

  private publishHealthEvidence(): void {
    recordRpcHealthEvidence({
      chainId: this.chainId,
      configFingerprint: this.configFingerprint,
      endpointIds: this.states.map(({ endpoint }) => endpoint.id),
      health: this.getHealth(),
    });
  }
}

export {
  MAX_BODY_BYTES as RPC_MAX_RESPONSE_BYTES,
  MAX_READ_SESSION_CALLS as RPC_READ_SESSION_MAX_CALLS,
};

/** Naming aliases for callers that refer to the adapter as a client. */
export { RpcRouter as JsonRpcRouter, RpcRouter as RpcClient };

function validateParams(method: string, params: unknown): void {
  try {
    if (
      params === undefined ||
      ((Array.isArray(params) || isRecord(params)) &&
        isBoundedJsonValue(params, {
          bytes: 0,
          nodes: 0,
          limit: requestByteLimit(method),
        }))
    )
      return;
  } catch {
    // Malformed inputs have one public failure code.
  }
  throw new RpcAdapterError("configuration");
}

function encodeRequest(method: string, params: unknown, id: JsonRpcId): string {
  return serializeJson(
    { jsonrpc: "2.0", id, method, params: params ?? [] },
    "configuration",
    requestByteLimit(method),
  );
}
