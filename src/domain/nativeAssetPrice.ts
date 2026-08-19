import { canonicalizeEip155ChainId, type Eip155ChainId } from "./chain";

const MAX_DATE_MILLISECONDS = 8_640_000_000_000_000;

/** A deliberately conservative display-only ceiling of one billion USD. */
export const MAX_NATIVE_ASSET_USD_MICRODOLLARS = 1_000_000_000_000_000n;

export type NativeAssetId = `${Eip155ChainId}/native`;
export type NativeAssetPriceUnavailableReason = "testnet" | "unsupported-chain";

export interface NativeAssetPriceObservationInput {
  readonly chainId: string;
  readonly currentUsdMicrodollars: bigint;
  readonly previousUsdMicrodollars?: bigint;
  readonly observedAtMs: number;
}

export interface NativeAssetPriceObservation {
  readonly phase: "ready";
  readonly chainId: Eip155ChainId;
  readonly assetId: NativeAssetId;
  readonly source: "defillama";
  readonly trust: "third-party-unverified";
  readonly currentUsdMicrodollars: bigint;
  readonly previousUsdMicrodollars?: bigint;
  readonly observedAtMs: number;
}

export interface NativeAssetPriceUnavailable {
  readonly phase: "unavailable";
  readonly chainId: Eip155ChainId;
  readonly assetId: NativeAssetId;
  readonly reason: NativeAssetPriceUnavailableReason;
}

export type NativeAssetPriceResult =
  NativeAssetPriceObservation | NativeAssetPriceUnavailable;

export class NativeAssetPriceValidationError extends Error {
  constructor() {
    super("Invalid native asset price result");
    this.name = "NativeAssetPriceValidationError";
  }
}

type ExactRecord = Record<string, unknown>;

function fail(): never {
  throw new NativeAssetPriceValidationError();
}

function captureRecord(candidate: unknown): ExactRecord {
  if (!candidate || typeof candidate !== "object") {
    return fail();
  }
  let prototype: object | null;
  let keys: readonly PropertyKey[];
  try {
    if (Array.isArray(candidate)) return fail();
    prototype = Object.getPrototypeOf(candidate) as object | null;
    keys = Reflect.ownKeys(candidate);
  } catch {
    return fail();
  }
  if (
    (prototype !== Object.prototype && prototype !== null) ||
    keys.length > 10 ||
    keys.some((key) => typeof key !== "string" || key.length > 64)
  ) {
    return fail();
  }
  const result = Object.create(null) as ExactRecord;
  for (const key of keys) {
    let descriptor: PropertyDescriptor | undefined;
    try {
      descriptor = Object.getOwnPropertyDescriptor(candidate, key);
    } catch {
      return fail();
    }
    if (!descriptor?.enumerable || !("value" in descriptor)) return fail();
    result[key as string] = descriptor.value;
  }
  return result;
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
    fail();
  }
}

function canonicalChainId(candidate: unknown): Eip155ChainId {
  if (
    typeof candidate !== "string" ||
    candidate.length === 0 ||
    candidate.length > 64
  ) {
    return fail();
  }
  try {
    return canonicalizeEip155ChainId(candidate);
  } catch {
    return fail();
  }
}

function microdollars(candidate: unknown): bigint {
  if (
    typeof candidate !== "bigint" ||
    candidate <= 0n ||
    candidate > MAX_NATIVE_ASSET_USD_MICRODOLLARS
  ) {
    return fail();
  }
  return candidate;
}

function observationTime(candidate: unknown): number {
  if (
    typeof candidate !== "number" ||
    !Number.isSafeInteger(candidate) ||
    candidate < 0 ||
    candidate > MAX_DATE_MILLISECONDS
  ) {
    return fail();
  }
  return candidate;
}

export function nativeAssetId(chainIdCandidate: unknown): NativeAssetId {
  return `${canonicalChainId(chainIdCandidate)}/native`;
}

/** Constructs fixed-source, display-only price evidence from integer units. */
export function createNativeAssetPriceObservation(
  inputCandidate: NativeAssetPriceObservationInput,
): NativeAssetPriceObservation {
  const input = captureRecord(inputCandidate);
  const hasPrevious = Object.hasOwn(input, "previousUsdMicrodollars");
  requireExactKeys(
    input,
    hasPrevious
      ? [
          "chainId",
          "currentUsdMicrodollars",
          "previousUsdMicrodollars",
          "observedAtMs",
        ]
      : ["chainId", "currentUsdMicrodollars", "observedAtMs"],
  );
  const chainId = canonicalChainId(input.chainId);
  return Object.freeze({
    phase: "ready" as const,
    chainId,
    assetId: nativeAssetId(chainId),
    source: "defillama" as const,
    trust: "third-party-unverified" as const,
    currentUsdMicrodollars: microdollars(input.currentUsdMicrodollars),
    ...(hasPrevious
      ? {
          previousUsdMicrodollars: microdollars(input.previousUsdMicrodollars),
        }
      : {}),
    observedAtMs: observationTime(input.observedAtMs),
  });
}

export function createUnavailableNativeAssetPrice(
  chainIdCandidate: unknown,
  reasonCandidate: unknown,
): NativeAssetPriceUnavailable {
  const chainId = canonicalChainId(chainIdCandidate);
  if (
    reasonCandidate !== "testnet" &&
    reasonCandidate !== "unsupported-chain"
  ) {
    return fail();
  }
  return Object.freeze({
    phase: "unavailable" as const,
    chainId,
    assetId: nativeAssetId(chainId),
    reason: reasonCandidate,
  });
}

/** Rebuilds an exact owned result without invoking caller-controlled getters. */
export function revalidateNativeAssetPriceResult(
  candidate: unknown,
): NativeAssetPriceResult {
  const record = captureRecord(candidate);
  if (record.phase === "unavailable") {
    requireExactKeys(record, ["phase", "chainId", "assetId", "reason"]);
    const rebuilt = createUnavailableNativeAssetPrice(
      record.chainId,
      record.reason,
    );
    if (record.assetId !== rebuilt.assetId) return fail();
    return rebuilt;
  }
  if (record.phase !== "ready") return fail();
  const hasPrevious = Object.hasOwn(record, "previousUsdMicrodollars");
  requireExactKeys(
    record,
    hasPrevious
      ? [
          "phase",
          "chainId",
          "assetId",
          "source",
          "trust",
          "currentUsdMicrodollars",
          "previousUsdMicrodollars",
          "observedAtMs",
        ]
      : [
          "phase",
          "chainId",
          "assetId",
          "source",
          "trust",
          "currentUsdMicrodollars",
          "observedAtMs",
        ],
  );
  const rebuilt = createNativeAssetPriceObservation({
    chainId: record.chainId as string,
    currentUsdMicrodollars: record.currentUsdMicrodollars as bigint,
    ...(hasPrevious
      ? { previousUsdMicrodollars: record.previousUsdMicrodollars as bigint }
      : {}),
    observedAtMs: record.observedAtMs as number,
  });
  if (
    record.assetId !== rebuilt.assetId ||
    record.source !== rebuilt.source ||
    record.trust !== rebuilt.trust
  ) {
    return fail();
  }
  return rebuilt;
}
