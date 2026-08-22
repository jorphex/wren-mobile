import type { SQLiteDatabase } from "expo-sqlite";
import { getAddress, ZeroAddress } from "ethers";

import {
  insertAcceptedCustomErc20Definition,
  type StoredCustomErc20Definition,
} from "../adapters/sqlite/customErc20Definitions";
import { readEvmChainRegistry } from "../adapters/sqlite/chains";
import {
  revalidateCustomErc20MetadataObservation,
  type CustomErc20MetadataObservation,
} from "../domain/customErc20Metadata";
import {
  canonicalizeEip155ChainId,
  type Eip155ChainId,
  type EvmChainConfig,
} from "../domain/chain";
import type { RpcPort } from "../ports/rpc";
import {
  CustomErc20MetadataError,
  observeCustomErc20Metadata,
} from "./customErc20Metadata";
import { notifyAssetPortfolioRegistryChanged } from "./assetPortfolioRegistryEvents";

export const CUSTOM_ERC20_ADMISSION_TTL_MS = 5 * 60 * 1_000;
export const MAX_PENDING_CUSTOM_ERC20_ADMISSIONS = 16;

const MAX_DATE_MILLISECONDS = 8_640_000_000_000_000;
const REVIEW_RANDOM_BYTES = 16;
const MAX_ID_ATTEMPTS = 3;
const REVIEW_ID = /^erc20-review:[0-9a-f]{32}$/;
const HASH = /^0x[0-9a-f]{64}$/;
const PREPARE_KEYS = Object.freeze(["chainId", "contractAddress"] as const);
const ADMIT_KEYS = Object.freeze(["reviewId", "evidenceFingerprint"] as const);
const CANCEL_KEYS = Object.freeze(["reviewId"] as const);
const OPTIONS_KEYS = Object.freeze(["signal"] as const);
const DEPENDENCY_KEYS = Object.freeze([
  "createRpc",
  "randomBytes",
  "nowMs",
] as const);

export type CustomErc20AdmissionErrorCode =
  | "invalid-request"
  | "capacity-reached"
  | "secure-random-unavailable"
  | "preparation-failed"
  | "cancelled"
  | "review-unavailable"
  | "review-expired"
  | "evidence-mismatch"
  | "admission-failed";

export class CustomErc20AdmissionError extends Error {
  constructor(readonly code: CustomErc20AdmissionErrorCode) {
    super(`Custom ERC-20 admission failed: ${code}`);
    this.name = "CustomErc20AdmissionError";
  }
}

export interface CustomErc20AdmissionDependencies {
  /** Must return a fresh router used exclusively by this preparation. */
  readonly createRpc: (chain: EvmChainConfig) => RpcPort;
  /** Must return bytes from a platform cryptographically secure generator. */
  readonly randomBytes: (length: number) => Promise<Uint8Array>;
  readonly nowMs?: () => number;
}

export interface PrepareCustomErc20AdmissionInput {
  readonly chainId: string;
  readonly contractAddress: string;
}

export interface PrepareCustomErc20AdmissionOptions {
  readonly signal?: AbortSignal;
}

export interface CustomErc20AdmissionReview {
  readonly reviewId: `erc20-review:${string}`;
  readonly evidence: CustomErc20MetadataObservation;
  readonly expiresAtMs: number;
}

export interface AdmitCustomErc20Input {
  readonly reviewId: string;
  readonly evidenceFingerprint: string;
}

export interface CancelCustomErc20AdmissionInput {
  readonly reviewId: string;
}

export interface CustomErc20AdmissionService {
  prepare(
    input: PrepareCustomErc20AdmissionInput,
    options?: PrepareCustomErc20AdmissionOptions,
  ): Promise<CustomErc20AdmissionReview>;
  admit(input: AdmitCustomErc20Input): Promise<StoredCustomErc20Definition>;
  cancel(input: CancelCustomErc20AdmissionInput): void;
}

interface PendingReview {
  readonly observation: CustomErc20MetadataObservation;
  readonly expiresAtMs: number;
}

type ExactRecord = Record<string, unknown>;

function fail(code: CustomErc20AdmissionErrorCode): never {
  throw new CustomErc20AdmissionError(code);
}

function captureExactRecord(
  input: unknown,
  requiredKeys: readonly string[],
  optionalKeys: readonly string[] = [],
): ExactRecord {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    fail("invalid-request");
  }
  try {
    const prototype = Object.getPrototypeOf(input);
    const keys = Reflect.ownKeys(input);
    const allowedKeys = [...requiredKeys, ...optionalKeys];
    if (
      (prototype !== Object.prototype && prototype !== null) ||
      keys.length < requiredKeys.length ||
      keys.length > allowedKeys.length ||
      keys.some((key) => typeof key !== "string" || !allowedKeys.includes(key))
    ) {
      fail("invalid-request");
    }
    const captured = Object.create(null) as ExactRecord;
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(input, key);
      if (!descriptor?.enumerable || !("value" in descriptor)) {
        fail("invalid-request");
      }
      captured[key as string] = descriptor.value;
    }
    if (requiredKeys.some((key) => !Object.hasOwn(captured, key))) {
      fail("invalid-request");
    }
    return captured;
  } catch (error) {
    if (error instanceof CustomErc20AdmissionError) throw error;
    fail("invalid-request");
  }
}

function captureDependencies(
  input: unknown,
): Required<CustomErc20AdmissionDependencies> {
  const captured = captureExactRecord(
    input,
    DEPENDENCY_KEYS.slice(0, 2),
    DEPENDENCY_KEYS.slice(2),
  );
  if (
    typeof captured.createRpc !== "function" ||
    typeof captured.randomBytes !== "function" ||
    (captured.nowMs !== undefined && typeof captured.nowMs !== "function")
  ) {
    fail("invalid-request");
  }
  return Object.freeze({
    createRpc: captured.createRpc as (chain: EvmChainConfig) => RpcPort,
    randomBytes: captured.randomBytes as (
      length: number,
    ) => Promise<Uint8Array>,
    nowMs: (captured.nowMs ?? Date.now) as () => number,
  });
}

function captureOptions(input: unknown): AbortSignal | undefined {
  if (input === undefined) return undefined;
  const captured = captureExactRecord(input, [], OPTIONS_KEYS);
  if (captured.signal === undefined) return undefined;
  if (
    typeof AbortSignal === "undefined" ||
    !(captured.signal instanceof AbortSignal)
  ) {
    fail("invalid-request");
  }
  return captured.signal as AbortSignal;
}

function canonicalPrepareInput(input: unknown): Readonly<{
  chainId: Eip155ChainId;
  contractAddress: string;
}> {
  const captured = captureExactRecord(input, PREPARE_KEYS);
  let chainId: Eip155ChainId;
  let contractAddress: string;
  try {
    chainId = canonicalizeEip155ChainId(captured.chainId);
    if (
      typeof captured.contractAddress !== "string" ||
      captured.contractAddress.length !== 42
    ) {
      fail("invalid-request");
    }
    contractAddress = getAddress(captured.contractAddress);
    if (
      contractAddress !== captured.contractAddress ||
      contractAddress === ZeroAddress
    ) {
      fail("invalid-request");
    }
  } catch (error) {
    if (error instanceof CustomErc20AdmissionError) throw error;
    fail("invalid-request");
  }
  return Object.freeze({ chainId, contractAddress });
}

function readTime(nowMs: () => number): number {
  let value: number;
  try {
    value = nowMs();
  } catch {
    return fail("preparation-failed");
  }
  if (
    !Number.isSafeInteger(value) ||
    value < 0 ||
    value > MAX_DATE_MILLISECONDS
  ) {
    fail("preparation-failed");
  }
  return value;
}

function assertNotCancelled(signal: AbortSignal | undefined): void {
  if (signal?.aborted) fail("cancelled");
}

function canonicalReviewId(value: unknown): `erc20-review:${string}` {
  if (typeof value !== "string" || !REVIEW_ID.test(value)) {
    fail("invalid-request");
  }
  return value as `erc20-review:${string}`;
}

function canonicalFingerprint(value: unknown): `0x${string}` {
  if (typeof value !== "string" || !HASH.test(value)) {
    fail("invalid-request");
  }
  return value as `0x${string}`;
}

async function randomReviewId(
  randomBytes: (length: number) => Promise<Uint8Array>,
): Promise<`erc20-review:${string}`> {
  let bytes: Uint8Array;
  try {
    bytes = await randomBytes(REVIEW_RANDOM_BYTES);
    if (
      !(bytes instanceof Uint8Array) ||
      Object.getPrototypeOf(bytes) !== Uint8Array.prototype ||
      bytes.length !== REVIEW_RANDOM_BYTES
    ) {
      fail("secure-random-unavailable");
    }
    let hex = "";
    for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
    return `erc20-review:${hex}`;
  } catch (error) {
    if (error instanceof CustomErc20AdmissionError) throw error;
    fail("secure-random-unavailable");
  }
}

function publicReview(
  reviewId: `erc20-review:${string}`,
  pending: PendingReview,
): CustomErc20AdmissionReview {
  return Object.freeze({
    reviewId,
    evidence: revalidateCustomErc20MetadataObservation(pending.observation),
    expiresAtMs: pending.expiresAtMs,
  });
}

/**
 * Creates a process-local, restart-ephemeral admission capability service.
 * Its RPC factory must return a fresh router for each preparation; reuse is
 * rejected because the metadata observer owns the router during acquisition.
 */
export function createCustomErc20AdmissionService(
  database: SQLiteDatabase,
  dependencyCandidate: CustomErc20AdmissionDependencies,
): CustomErc20AdmissionService {
  const dependencies = captureDependencies(dependencyCandidate);
  const pending = new Map<`erc20-review:${string}`, PendingReview>();
  const reservedIds = new Set<`erc20-review:${string}`>();
  const usedRpcPorts = new WeakSet<object>();
  let preparing = 0;

  const purgeExpired = (nowMs: number) => {
    for (const [reviewId, review] of pending) {
      if (nowMs >= review.expiresAtMs) pending.delete(reviewId);
    }
  };

  const prepare = async (
    inputCandidate: PrepareCustomErc20AdmissionInput,
    optionsCandidate?: PrepareCustomErc20AdmissionOptions,
  ): Promise<CustomErc20AdmissionReview> => {
    const input = canonicalPrepareInput(inputCandidate);
    const signal = captureOptions(optionsCandidate);
    assertNotCancelled(signal);
    const capacityTime = readTime(dependencies.nowMs);
    assertNotCancelled(signal);
    purgeExpired(capacityTime);
    if (pending.size + preparing >= MAX_PENDING_CUSTOM_ERC20_ADMISSIONS) {
      fail("capacity-reached");
    }
    preparing += 1;
    let reviewId: `erc20-review:${string}` | undefined;
    let rejectAbort: ((error: CustomErc20AdmissionError) => void) | undefined;
    const abortPromise = new Promise<never>((_resolve, reject) => {
      rejectAbort = reject;
    });
    const cancelPreparation = () => {
      rejectAbort?.(new CustomErc20AdmissionError("cancelled"));
    };
    const removePreparationAbort = () => {
      try {
        signal?.removeEventListener("abort", cancelPreparation);
      } catch {
        // Listener cleanup cannot change the terminal result.
      }
      rejectAbort = undefined;
    };
    const waitFor = async <Value>(stage: Promise<Value>): Promise<Value> => {
      try {
        const result = signal
          ? await Promise.race([stage, abortPromise])
          : await stage;
        assertNotCancelled(signal);
        return result;
      } catch (error) {
        if (signal?.aborted) fail("cancelled");
        throw error;
      }
    };
    try {
      signal?.addEventListener("abort", cancelPreparation, { once: true });
      assertNotCancelled(signal);
      for (let attempt = 0; attempt < MAX_ID_ATTEMPTS; attempt += 1) {
        const candidate = await waitFor(
          randomReviewId(dependencies.randomBytes),
        );
        assertNotCancelled(signal);
        if (!pending.has(candidate) && !reservedIds.has(candidate)) {
          reservedIds.add(candidate);
          reviewId = candidate;
          break;
        }
      }
      if (!reviewId) fail("secure-random-unavailable");
      const registry = await waitFor(readEvmChainRegistry(database));
      const chain = registry.chains.find(
        (candidate) => candidate.id === input.chainId,
      );
      if (!chain?.enabled) fail("preparation-failed");
      assertNotCancelled(signal);
      removePreparationAbort();
      assertNotCancelled(signal);
      let rpc: RpcPort;
      try {
        rpc = dependencies.createRpc(chain);
        if (!rpc || typeof rpc !== "object" || usedRpcPorts.has(rpc)) {
          fail("preparation-failed");
        }
        usedRpcPorts.add(rpc);
      } catch (error) {
        if (error instanceof CustomErc20AdmissionError) throw error;
        fail("preparation-failed");
      }
      const observed = await observeCustomErc20Metadata(
        rpc,
        chain,
        input.contractAddress,
        signal
          ? { signal, nowMs: dependencies.nowMs }
          : { nowMs: dependencies.nowMs },
      );
      const observation = revalidateCustomErc20MetadataObservation(observed);
      if (
        observation.definition.chainId !== input.chainId ||
        observation.definition.contractAddress !== input.contractAddress ||
        observation.observedAtMs >
          MAX_DATE_MILLISECONDS - CUSTOM_ERC20_ADMISSION_TTL_MS
      ) {
        fail("preparation-failed");
      }
      const retained = Object.freeze({
        observation,
        expiresAtMs: observation.observedAtMs + CUSTOM_ERC20_ADMISSION_TTL_MS,
      });
      pending.set(reviewId, retained);
      return publicReview(reviewId, retained);
    } catch (error) {
      if (error instanceof CustomErc20AdmissionError) throw error;
      if (
        error instanceof CustomErc20MetadataError &&
        error.code === "cancelled"
      ) {
        fail("cancelled");
      }
      fail("preparation-failed");
    } finally {
      removePreparationAbort();
      preparing -= 1;
      if (reviewId) reservedIds.delete(reviewId);
    }
  };

  const admit = async (
    inputCandidate: AdmitCustomErc20Input,
  ): Promise<StoredCustomErc20Definition> => {
    const input = captureExactRecord(inputCandidate, ADMIT_KEYS);
    const reviewId = canonicalReviewId(input.reviewId);
    const taken = pending.get(reviewId);
    if (taken) pending.delete(reviewId);
    const fingerprint = canonicalFingerprint(input.evidenceFingerprint);
    if (!taken) fail("review-unavailable");
    if (fingerprint !== taken.observation.evidenceFingerprint) {
      fail("evidence-mismatch");
    }
    let acceptedAtMs: number;
    try {
      acceptedAtMs = dependencies.nowMs();
    } catch {
      return fail("admission-failed");
    }
    if (
      !Number.isSafeInteger(acceptedAtMs) ||
      acceptedAtMs < taken.observation.observedAtMs ||
      acceptedAtMs > MAX_DATE_MILLISECONDS
    ) {
      fail("admission-failed");
    }
    if (acceptedAtMs >= taken.expiresAtMs) fail("review-expired");
    try {
      const accepted = await insertAcceptedCustomErc20Definition(
        database,
        taken.observation,
        acceptedAtMs,
      );
      notifyAssetPortfolioRegistryChanged();
      return accepted;
    } catch {
      return fail("admission-failed");
    }
  };

  const cancel = (inputCandidate: CancelCustomErc20AdmissionInput): void => {
    const input = captureExactRecord(inputCandidate, CANCEL_KEYS);
    pending.delete(canonicalReviewId(input.reviewId));
  };

  return Object.freeze({ prepare, admit, cancel });
}
