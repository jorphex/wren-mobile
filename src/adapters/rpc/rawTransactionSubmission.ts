import { keccak256, Transaction } from "ethers";

import {
  canonicalizeEip155ChainId,
  canonicalizeHttpsUrl,
  type Eip155ChainId,
} from "../../domain/chain";
import {
  LEGACY_TRANSACTION_MAX_BYTES,
  MAX_CONTRACT_CALL_TRANSACTION_BYTES,
} from "../../domain/contractCallLimits";
import {
  matchesRpcReferenceBlock,
  parseRpcReferenceBlock,
} from "../../domain/rpcEvidence";
import type {
  ExactRawTransactionSubmissionInput,
  ExactRawTransactionSubmissionPort,
  ExactRawTransactionSubmissionResult,
  RawTransactionSubmissionOptions,
} from "../../ports/rawTransactionSubmission";
import type { RpcReferenceBlock, RpcTransport } from "../../ports/rpc";
import { computeRpcConfigFingerprint } from "./router";

const DEFAULT_TIMEOUT_MS = 5_000;
const MAX_RESPONSE_BYTES = 64 * 1024;
const MAX_RAW_TRANSACTION_BYTES = MAX_CONTRACT_CALL_TRANSACTION_BYTES;
const MAX_ENDPOINTS = 5;
const MAX_JSON_RPC_ID = Number.MAX_SAFE_INTEGER;
const TRANSACTION_HASH = /^0x[0-9a-f]{64}$/;
const TYPE_2_TRANSACTION = /^0x02(?:[0-9a-f]{2})+$/;
const TYPE_4_TRANSACTION = /^0x04(?:[0-9a-f]{2})+$/;
const SECP256K1_HALF_ORDER =
  0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0n;
const REQUEST_HEADERS = Object.freeze({
  "content-type": "application/json",
});

export type RawTransactionSubmissionFailureCode =
  "configuration" | "invalid-transaction" | "unavailable" | "uncertain";

/** URL, server text, and transport details never cross this boundary. */
export class RawTransactionSubmissionError extends Error {
  constructor(readonly code: RawTransactionSubmissionFailureCode) {
    super("Raw transaction submission failed");
    this.name = "RawTransactionSubmissionError";
  }
}

interface CanonicalEndpoint {
  readonly id: string;
  readonly url: string;
  readonly enabled: boolean;
}

interface CanonicalConfigSnapshot {
  readonly chainId: Eip155ChainId;
  readonly endpoints: readonly CanonicalEndpoint[];
}

interface OwnedOptionsSnapshot {
  readonly config: CanonicalConfigSnapshot;
  readonly transport: RpcTransport;
  readonly timeoutMs: number;
  readonly referenceBlock: RpcReferenceBlock | undefined;
}

interface JsonRpcSuccess {
  readonly jsonrpc: "2.0";
  readonly id: number;
  readonly result: unknown;
}

interface JsonRpcRemoteError {
  readonly jsonrpc: "2.0";
  readonly id: number;
  readonly error: Readonly<{
    readonly code: number;
    readonly message: string;
  }>;
}

type JsonRpcResponse = JsonRpcSuccess | JsonRpcRemoteError;

type InternalFailureCode =
  | "cancelled"
  | "timeout"
  | "transport"
  | "http"
  | "body-too-large"
  | "malformed"
  | "remote-error";

class InternalRequestError extends Error {
  constructor(readonly code: InternalFailureCode) {
    super("RPC request failed");
    this.name = "InternalRequestError";
  }
}

const defaultTransport: RpcTransport = Object.freeze({
  fetch: (url: string, init: RequestInit) => fetch(url, init),
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readOwnDataProperties(
  candidate: unknown,
  allowedKeys: readonly string[],
  requiredKeys: readonly string[],
): ReadonlyMap<string, unknown> {
  if (!isRecord(candidate)) {
    throw new RawTransactionSubmissionError("configuration");
  }
  try {
    const allowed = new Set(allowedKeys);
    const keys = Reflect.ownKeys(candidate);
    if (
      keys.some((key) => typeof key !== "string" || !allowed.has(key)) ||
      requiredKeys.some((key) => !keys.includes(key))
    ) {
      throw new RawTransactionSubmissionError("configuration");
    }
    const values = new Map<string, unknown>();
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(candidate, key);
      if (
        !descriptor?.enumerable ||
        !("value" in descriptor) ||
        descriptor.get !== undefined ||
        descriptor.set !== undefined
      ) {
        throw new RawTransactionSubmissionError("configuration");
      }
      values.set(key as string, descriptor.value);
    }
    return values;
  } catch (error) {
    if (error instanceof RawTransactionSubmissionError) throw error;
    throw new RawTransactionSubmissionError("configuration");
  }
}

function snapshotEndpoints(candidate: unknown): readonly CanonicalEndpoint[] {
  if (!Array.isArray(candidate)) {
    throw new RawTransactionSubmissionError("configuration");
  }
  let length: number;
  try {
    const descriptor = Object.getOwnPropertyDescriptor(candidate, "length");
    if (!descriptor || !("value" in descriptor)) {
      throw new RawTransactionSubmissionError("configuration");
    }
    length = descriptor.value as number;
  } catch (error) {
    if (error instanceof RawTransactionSubmissionError) throw error;
    throw new RawTransactionSubmissionError("configuration");
  }
  if (!Number.isSafeInteger(length) || length < 1 || length > MAX_ENDPOINTS) {
    throw new RawTransactionSubmissionError("configuration");
  }

  const endpoints: CanonicalEndpoint[] = [];
  for (let index = 0; index < length; index += 1) {
    let endpointCandidate: unknown;
    try {
      const descriptor = Object.getOwnPropertyDescriptor(
        candidate,
        String(index),
      );
      if (!descriptor?.enumerable || !("value" in descriptor)) {
        throw new RawTransactionSubmissionError("configuration");
      }
      endpointCandidate = descriptor.value;
    } catch (error) {
      if (error instanceof RawTransactionSubmissionError) throw error;
      throw new RawTransactionSubmissionError("configuration");
    }
    const values = readOwnDataProperties(
      endpointCandidate,
      ["id", "url", "enabled"],
      ["id", "url"],
    );
    const id = values.get("id");
    const url = values.get("url");
    const enabled = values.has("enabled") ? values.get("enabled") : true;
    if (
      typeof id !== "string" ||
      typeof url !== "string" ||
      typeof enabled !== "boolean"
    ) {
      throw new RawTransactionSubmissionError("configuration");
    }
    endpoints.push(
      Object.freeze({
        id,
        url: canonicalizeHttpsUrl(url),
        enabled,
      }),
    );
  }
  return Object.freeze(endpoints);
}

function snapshotTransport(candidate: unknown): RpcTransport {
  if (candidate === undefined) return defaultTransport;
  if (typeof candidate === "function") {
    const fetch = candidate as RpcTransport["fetch"];
    return Object.freeze({
      fetch: (url: string, init: RequestInit) => fetch(url, init),
    });
  }
  if (typeof candidate !== "object" || candidate === null) {
    throw new RawTransactionSubmissionError("configuration");
  }
  let fetch: unknown;
  try {
    // Capture once. Later changes or Proxy `get` results cannot change the
    // transport authority held by this adapter instance.
    fetch = Reflect.get(candidate, "fetch");
  } catch {
    throw new RawTransactionSubmissionError("configuration");
  }
  if (typeof fetch !== "function") {
    throw new RawTransactionSubmissionError("configuration");
  }
  return Object.freeze({
    fetch: (url: string, init: RequestInit) =>
      (fetch as RpcTransport["fetch"]).call(candidate, url, init),
  });
}

function snapshotOptions(
  candidate: RawTransactionSubmissionOptions,
): OwnedOptionsSnapshot {
  const values = readOwnDataProperties(
    candidate,
    ["chainId", "endpoints", "transport", "timeoutMs", "referenceBlock"],
    ["chainId", "endpoints"],
  );
  const chainId = canonicalizeEip155ChainId(values.get("chainId"));
  const endpoints = snapshotEndpoints(values.get("endpoints"));
  let referenceBlock: RpcReferenceBlock | undefined;
  if (values.has("referenceBlock")) {
    const reference = readOwnDataProperties(
      values.get("referenceBlock"),
      ["number", "hash"],
      ["number", "hash"],
    );
    referenceBlock = parseRpcReferenceBlock(
      reference.get("number"),
      reference.get("hash"),
    );
  }
  const transport = snapshotTransport(values.get("transport"));
  const timeoutCandidate = values.has("timeoutMs")
    ? values.get("timeoutMs")
    : DEFAULT_TIMEOUT_MS;
  if (
    typeof timeoutCandidate !== "number" ||
    !Number.isFinite(timeoutCandidate) ||
    timeoutCandidate <= 0 ||
    timeoutCandidate > 60_000
  ) {
    throw new RawTransactionSubmissionError("configuration");
  }
  return Object.freeze({
    config: Object.freeze({ chainId, endpoints }),
    transport,
    timeoutMs: timeoutCandidate,
    referenceBlock,
  });
}

function canonicalizeInput(input: ExactRawTransactionSubmissionInput): {
  readonly rawTransaction: `0x02${string}` | `0x04${string}`;
  readonly expectedHash: `0x${string}`;
  readonly chainId: bigint;
} {
  if (!isRecord(input)) {
    throw new RawTransactionSubmissionError("invalid-transaction");
  }
  let rawTransaction: unknown;
  let expectedHash: unknown;
  try {
    const prototype = Object.getPrototypeOf(input);
    const keys = Reflect.ownKeys(input);
    if (
      (prototype !== Object.prototype && prototype !== null) ||
      keys.length !== 2 ||
      !keys.includes("rawTransaction") ||
      !keys.includes("expectedHash")
    ) {
      throw new RawTransactionSubmissionError("invalid-transaction");
    }
    const rawDescriptor = Object.getOwnPropertyDescriptor(
      input,
      "rawTransaction",
    );
    const hashDescriptor = Object.getOwnPropertyDescriptor(
      input,
      "expectedHash",
    );
    if (
      !rawDescriptor?.enumerable ||
      !("value" in rawDescriptor) ||
      !hashDescriptor?.enumerable ||
      !("value" in hashDescriptor)
    ) {
      throw new RawTransactionSubmissionError("invalid-transaction");
    }
    rawTransaction = rawDescriptor.value;
    expectedHash = hashDescriptor.value;
  } catch (error) {
    if (error instanceof RawTransactionSubmissionError) throw error;
    throw new RawTransactionSubmissionError("invalid-transaction");
  }

  if (
    typeof rawTransaction !== "string" ||
    rawTransaction.length < 6 ||
    rawTransaction.length > MAX_RAW_TRANSACTION_BYTES * 2 + 2 ||
    (!TYPE_2_TRANSACTION.test(rawTransaction) &&
      !TYPE_4_TRANSACTION.test(rawTransaction)) ||
    typeof expectedHash !== "string" ||
    !TRANSACTION_HASH.test(expectedHash)
  ) {
    throw new RawTransactionSubmissionError("invalid-transaction");
  }

  let transaction: Transaction;
  let localHash: string;
  try {
    transaction = Transaction.from(rawTransaction);
    localHash = keccak256(rawTransaction);
    const signature = transaction.signature;
    if (
      (transaction.type !== 2 && transaction.type !== 4) ||
      (transaction.type === 4 &&
        rawTransaction.length > LEGACY_TRANSACTION_MAX_BYTES * 2 + 2) ||
      signature === null ||
      !transaction.isValid() ||
      BigInt(signature.r) === 0n ||
      BigInt(signature._s) === 0n ||
      BigInt(signature._s) > SECP256K1_HALF_ORDER ||
      transaction.serialized !== rawTransaction ||
      transaction.hash !== localHash ||
      localHash !== expectedHash
    ) {
      throw new RawTransactionSubmissionError("invalid-transaction");
    }
  } catch (error) {
    if (error instanceof RawTransactionSubmissionError) throw error;
    throw new RawTransactionSubmissionError("invalid-transaction");
  }

  return {
    rawTransaction: rawTransaction as `0x02${string}` | `0x04${string}`,
    expectedHash: expectedHash as `0x${string}`,
    chainId: transaction.chainId,
  };
}

function canonicalChainQuantity(value: unknown): bigint {
  if (
    typeof value !== "string" ||
    !/^0x(?:0|[1-9a-f][0-9a-f]{0,63})$/.test(value) ||
    value === "0x0"
  ) {
    throw new InternalRequestError("malformed");
  }
  try {
    return BigInt(value);
  } catch {
    throw new InternalRequestError("malformed");
  }
}

function responseIsOk(response: Response): boolean {
  if (typeof response.ok === "boolean") return response.ok;
  return response.status >= 200 && response.status < 300;
}

function assertBoundedContentLength(response: Response): void {
  const value = response.headers?.get("content-length");
  if (value === null || value === undefined || value === "") return;
  if (!/^[0-9]+$/.test(value)) {
    throw new InternalRequestError("body-too-large");
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed > MAX_RESPONSE_BYTES) {
    throw new InternalRequestError("body-too-large");
  }
}

async function readBoundedBody(response: Response): Promise<string> {
  assertBoundedContentLength(response);
  if (!response.body) throw new InternalRequestError("body-too-large");

  let reader: ReadableStreamDefaultReader<Uint8Array>;
  try {
    reader = response.body.getReader();
  } catch {
    throw new InternalRequestError("body-too-large");
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      if (
        !(next.value instanceof Uint8Array) ||
        total + next.value.byteLength > MAX_RESPONSE_BYTES
      ) {
        throw new InternalRequestError("body-too-large");
      }
      total += next.value.byteLength;
      chunks.push(next.value);
    }
  } catch (error) {
    if (
      error instanceof InternalRequestError &&
      error.code === "body-too-large"
    ) {
      try {
        await reader.cancel();
      } catch {
        // The response is already being discarded.
      }
    }
    if (error instanceof InternalRequestError) throw error;
    throw new InternalRequestError("transport");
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
    throw new InternalRequestError("malformed");
  }
}

function decodeJsonRpcResponse(
  value: unknown,
  expectedId: number,
): JsonRpcResponse {
  if (!isRecord(value) || value.jsonrpc !== "2.0" || value.id !== expectedId) {
    throw new InternalRequestError("malformed");
  }
  const hasResult = Object.prototype.hasOwnProperty.call(value, "result");
  const hasError = Object.prototype.hasOwnProperty.call(value, "error");
  if (hasResult === hasError) throw new InternalRequestError("malformed");
  if (hasResult) {
    return { jsonrpc: "2.0", id: expectedId, result: value.result };
  }
  if (
    !isRecord(value.error) ||
    typeof value.error.code !== "number" ||
    !Number.isSafeInteger(value.error.code) ||
    typeof value.error.message !== "string" ||
    value.error.message.length > 1_024
  ) {
    throw new InternalRequestError("malformed");
  }
  return {
    jsonrpc: "2.0",
    id: expectedId,
    error: { code: value.error.code, message: value.error.message },
  };
}

export class RawTransactionSubmissionAdapter implements ExactRawTransactionSubmissionPort {
  private readonly chainId: Eip155ChainId;
  private readonly expectedChainId: bigint;
  private readonly configFingerprint: `0x${string}`;
  private readonly endpoints: readonly CanonicalEndpoint[];
  private readonly transport: RpcTransport;
  private readonly timeoutMs: number;
  private readonly referenceBlock: RpcReferenceBlock | undefined;
  private readonly activeControllers = new Set<AbortController>();
  private cancellationGeneration = 0;
  private requestId = 0;

  constructor(options: RawTransactionSubmissionOptions) {
    let snapshot: OwnedOptionsSnapshot;
    try {
      snapshot = snapshotOptions(options);
      this.chainId = snapshot.config.chainId;
      this.expectedChainId = BigInt(this.chainId.slice("eip155:".length));
      this.configFingerprint = computeRpcConfigFingerprint({
        chainId: snapshot.config.chainId,
        endpoints: snapshot.config.endpoints,
      }) as `0x${string}`;
      this.endpoints = snapshot.config.endpoints;
      this.transport = snapshot.transport;
      this.timeoutMs = snapshot.timeoutMs;
      this.referenceBlock = snapshot.referenceBlock;
    } catch {
      throw new RawTransactionSubmissionError("configuration");
    }
  }

  getChainId(): Eip155ChainId {
    return this.chainId;
  }

  getConfigFingerprint(): `0x${string}` {
    return this.configFingerprint;
  }

  cancelPending(): void {
    this.cancellationGeneration += 1;
    for (const controller of this.activeControllers) controller.abort();
    this.activeControllers.clear();
  }

  async submitExact(
    input: ExactRawTransactionSubmissionInput,
  ): Promise<ExactRawTransactionSubmissionResult> {
    const transaction = canonicalizeInput(input);
    if (transaction.chainId !== this.expectedChainId) {
      throw new RawTransactionSubmissionError("invalid-transaction");
    }
    if (typeof AbortController !== "function") {
      throw new RawTransactionSubmissionError("unavailable");
    }
    const generation = this.cancellationGeneration;
    const endpoint = await this.selectVerifiedEndpoint(generation);
    if (generation !== this.cancellationGeneration) {
      throw new RawTransactionSubmissionError("unavailable");
    }

    const id = this.nextRequestId();
    const body = JSON.stringify({
      jsonrpc: "2.0",
      id,
      method: "eth_sendRawTransaction",
      params: [transaction.rawTransaction],
    });
    let response: JsonRpcResponse;
    try {
      response = await this.send(endpoint, body, id, generation);
    } catch {
      throw new RawTransactionSubmissionError("uncertain");
    }
    if (
      "error" in response ||
      typeof response.result !== "string" ||
      !TRANSACTION_HASH.test(response.result) ||
      response.result !== transaction.expectedHash
    ) {
      throw new RawTransactionSubmissionError("uncertain");
    }
    return Object.freeze({
      transactionHash: transaction.expectedHash,
    });
  }

  private async selectVerifiedEndpoint(
    generation: number,
  ): Promise<CanonicalEndpoint> {
    for (const endpoint of this.endpoints) {
      if (!endpoint.enabled) continue;
      if (generation !== this.cancellationGeneration) {
        throw new RawTransactionSubmissionError("unavailable");
      }
      const id = this.nextRequestId();
      const body = JSON.stringify({
        jsonrpc: "2.0",
        id,
        method: "eth_chainId",
        params: [],
      });
      try {
        const response = await this.send(endpoint, body, id, generation);
        if (
          "error" in response ||
          canonicalChainQuantity(response.result) !== this.expectedChainId
        ) {
          continue;
        }
        if (this.referenceBlock) {
          const blockId = this.nextRequestId();
          const block = await this.send(
            endpoint,
            JSON.stringify({
              jsonrpc: "2.0",
              id: blockId,
              method: "eth_getBlockByNumber",
              params: [this.referenceBlock.number, false],
            }),
            blockId,
            generation,
          );
          if (
            "error" in block ||
            !matchesRpcReferenceBlock(block.result, this.referenceBlock)
          )
            continue;
        }
        return endpoint;
      } catch {
        // Verification may safely continue because no transaction was sent.
      }
    }
    throw new RawTransactionSubmissionError("unavailable");
  }

  private nextRequestId(): number {
    this.requestId = this.requestId >= MAX_JSON_RPC_ID ? 1 : this.requestId + 1;
    return this.requestId;
  }

  private async send(
    endpoint: CanonicalEndpoint,
    body: string,
    id: number,
    generation: number,
  ): Promise<JsonRpcResponse> {
    if (generation !== this.cancellationGeneration) {
      throw new InternalRequestError("cancelled");
    }
    const controller = new AbortController();
    this.activeControllers.add(controller);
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
    let operation: Promise<JsonRpcResponse>;
    try {
      operation = Promise.resolve(
        this.transport.fetch(endpoint.url, init),
      ).then(async (response) => {
        if (!responseIsOk(response)) throw new InternalRequestError("http");
        const text = await readBoundedBody(response);
        let value: unknown;
        try {
          value = JSON.parse(text);
        } catch {
          throw new InternalRequestError("malformed");
        }
        const decoded = decodeJsonRpcResponse(value, id);
        if ("error" in decoded) {
          throw new InternalRequestError("remote-error");
        }
        return decoded;
      });
    } catch {
      this.activeControllers.delete(controller);
      throw new InternalRequestError("transport");
    }
    const timeout = new Promise<JsonRpcResponse>((_, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
        reject(new InternalRequestError("timeout"));
      }, this.timeoutMs);
    });
    try {
      const result = await Promise.race([operation, timeout]);
      if (generation !== this.cancellationGeneration) {
        throw new InternalRequestError("cancelled");
      }
      return result;
    } catch (error) {
      if (error instanceof InternalRequestError) throw error;
      throw new InternalRequestError(timedOut ? "timeout" : "transport");
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      this.activeControllers.delete(controller);
      void operation.catch(() => undefined);
    }
  }
}

export function createRawTransactionSubmissionAdapter(
  options: RawTransactionSubmissionOptions,
): RawTransactionSubmissionAdapter {
  return new RawTransactionSubmissionAdapter(options);
}

export {
  MAX_RAW_TRANSACTION_BYTES as RAW_TRANSACTION_SUBMISSION_MAX_BYTES,
  MAX_RESPONSE_BYTES as RAW_TRANSACTION_SUBMISSION_MAX_RESPONSE_BYTES,
};
