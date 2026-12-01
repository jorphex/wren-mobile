import { canonicalizeEip155ChainId, type Eip155ChainId } from "./chain";

export const MAX_PRICE_OBSERVATION_TIME_MS = 8_640_000_000_000_000;
const MAX_USD_MICRODOLLARS = 1_000_000_000_000_000n;
const MAX_PORTFOLIO_ASSETS = 17;
const ERC20_ASSET_ID = /^(eip155:[1-9][0-9]*)\/erc20:(0x[0-9a-f]{40})$/u;

export type AssetPortfolioPriceUnavailableReason =
  "testnet" | "unsupported-chain";

export type AssetPortfolioPriceEntryInput =
  | Readonly<{
      assetId: string;
      kind: "native" | "erc20";
      phase: "priced";
      source?: "geckoterminal";
      currentUsdMicrodollars: bigint;
      previousUsdMicrodollars: bigint | null;
    }>
  | Readonly<{
      assetId: string;
      kind: "native" | "erc20";
      phase: "missing";
    }>
  | Readonly<{
      assetId: string;
      kind: "native" | "erc20";
      phase: "unobserved";
    }>
  | Readonly<{
      assetId: string;
      kind: "native" | "erc20";
      phase: "unavailable";
      reason: AssetPortfolioPriceUnavailableReason;
    }>;

export type AssetPortfolioPriceEntry = AssetPortfolioPriceEntryInput;

export interface PriceObservationTime {
  /** Cache ordering uses a monotonic millisecond value. */
  readonly observedAtMs: number;
  /** Reads the rebased timestamp for a request reserved before SQLite recovered. */
  readonly readSettledObservationTime?: () => number | undefined;
}

export function settledPriceObservationTime(
  time: PriceObservationTime,
): number | undefined {
  return time.readSettledObservationTime
    ? time.readSettledObservationTime()
    : time.observedAtMs;
}

export function comparePriceObservationTimes(
  left: PriceObservationTime,
  right: PriceObservationTime,
): number {
  const a = settledPriceObservationTime(left);
  const b = settledPriceObservationTime(right);
  // Unseeded reservations follow the persisted rows that will seed the clock.
  if (a === undefined && b !== undefined) return 1;
  if (b === undefined && a !== undefined) return -1;
  return (a ?? left.observedAtMs) - (b ?? right.observedAtMs);
}

interface TimedPriceEntry extends PriceObservationTime {
  readonly entry: AssetPortfolioPriceEntry;
}

export function comparePriceObservations(
  left: TimedPriceEntry,
  right: TimedPriceEntry,
): number {
  const timeOrder = comparePriceObservationTimes(left, right);
  const a = left.entry;
  const b = right.entry;
  if (
    timeOrder !== 0 ||
    a.phase !== "priced" ||
    b.phase !== "priced" ||
    a.assetId !== b.assetId ||
    a.source !== b.source ||
    a.currentUsdMicrodollars !== b.currentUsdMicrodollars
  ) {
    return timeOrder;
  }
  return (
    Number(a.previousUsdMicrodollars !== null) -
    Number(b.previousUsdMicrodollars !== null)
  );
}

export function assetPortfolioPriceKind(
  chainId: Eip155ChainId,
  assetId: string,
): AssetPortfolioPriceEntry["kind"] | undefined {
  if (assetId === `${chainId}/native`) return "native";
  const match = ERC20_ASSET_ID.exec(assetId);
  if (match?.[1] === chainId && match[2] !== `0x${"0".repeat(40)}`) {
    return "erc20";
  }
  return undefined;
}

export interface AssetPortfolioPriceObservationInput {
  readonly chainId: string;
  readonly observedAtMs: number | null;
  readonly entries: readonly AssetPortfolioPriceEntryInput[];
}

/**
 * Account-free, non-authorizing display evidence for native and admitted assets.
 */
export interface AssetPortfolioPriceObservation {
  readonly kind: "asset-portfolio-price-observation";
  readonly version: 1;
  readonly chainId: Eip155ChainId;
  readonly source: "defillama" | "defillama-and-geckoterminal";
  readonly trust: "third-party-unverified";
  readonly observedAtMs: number | null;
  readonly entries: readonly AssetPortfolioPriceEntry[];
}

export class AssetPortfolioPriceValidationError extends Error {
  constructor() {
    super("Invalid asset portfolio price observation");
    this.name = "AssetPortfolioPriceValidationError";
  }
}

type ExactRecord = Record<string, unknown>;

function fail(): never {
  throw new AssetPortfolioPriceValidationError();
}

function captureRecord(candidate: unknown, maximumKeys = 10): ExactRecord {
  if (!candidate || typeof candidate !== "object") return fail();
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
    keys.length > maximumKeys ||
    keys.some((key) => typeof key !== "string" || key.length > 64)
  ) {
    return fail();
  }
  const captured = Object.create(null) as ExactRecord;
  for (const key of keys) {
    let descriptor: PropertyDescriptor | undefined;
    try {
      descriptor = Object.getOwnPropertyDescriptor(candidate, key);
    } catch {
      return fail();
    }
    if (!descriptor?.enumerable || !("value" in descriptor)) return fail();
    captured[key as string] = descriptor.value;
  }
  return captured;
}

function captureArray(candidate: unknown): readonly unknown[] {
  let lengthDescriptor: PropertyDescriptor | undefined;
  let prototype: object | null;
  try {
    if (!Array.isArray(candidate)) return fail();
    prototype = Object.getPrototypeOf(candidate) as object | null;
    lengthDescriptor = Object.getOwnPropertyDescriptor(candidate, "length");
  } catch {
    return fail();
  }
  if (
    prototype !== Array.prototype ||
    !lengthDescriptor ||
    lengthDescriptor.enumerable ||
    !("value" in lengthDescriptor) ||
    !Number.isSafeInteger(lengthDescriptor.value) ||
    lengthDescriptor.value < 1 ||
    lengthDescriptor.value > MAX_PORTFOLIO_ASSETS
  ) {
    return fail();
  }
  const length = lengthDescriptor.value as number;
  let keys: readonly PropertyKey[];
  try {
    keys = Reflect.ownKeys(candidate);
  } catch {
    return fail();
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
    return fail();
  }
  const captured: unknown[] = [];
  for (let index = 0; index < length; index += 1) {
    let descriptor: PropertyDescriptor | undefined;
    try {
      descriptor = Object.getOwnPropertyDescriptor(candidate, String(index));
    } catch {
      return fail();
    }
    if (!descriptor?.enumerable || !("value" in descriptor)) return fail();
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

function canonicalTime(candidate: unknown): number | null {
  if (candidate === null) return null;
  if (
    typeof candidate !== "number" ||
    !Number.isSafeInteger(candidate) ||
    candidate < 0 ||
    candidate > MAX_PRICE_OBSERVATION_TIME_MS
  ) {
    return fail();
  }
  return candidate;
}

function canonicalPrice(candidate: unknown): bigint {
  if (
    typeof candidate !== "bigint" ||
    candidate <= 0n ||
    candidate > MAX_USD_MICRODOLLARS
  ) {
    return fail();
  }
  return candidate;
}

function canonicalEntry(
  candidate: unknown,
  chainId: Eip155ChainId,
): AssetPortfolioPriceEntry {
  const record = captureRecord(candidate, 6);
  if (
    record.phase !== "priced" &&
    record.phase !== "missing" &&
    record.phase !== "unobserved" &&
    record.phase !== "unavailable"
  ) {
    return fail();
  }
  requireExactKeys(
    record,
    record.phase === "priced"
      ? [
          "assetId",
          "kind",
          "phase",
          "currentUsdMicrodollars",
          "previousUsdMicrodollars",
          ...(Object.hasOwn(record, "source") ? ["source"] : []),
        ]
      : record.phase === "unavailable"
        ? ["assetId", "kind", "phase", "reason"]
        : ["assetId", "kind", "phase"],
  );
  if (typeof record.assetId !== "string" || record.assetId.length > 128) {
    return fail();
  }
  const kind = assetPortfolioPriceKind(chainId, record.assetId);
  if (!kind || kind !== record.kind) return fail();
  if (record.phase === "priced") {
    const poolQuote = Object.hasOwn(record, "source");
    if (
      poolQuote &&
      (record.source !== "geckoterminal" ||
        kind !== "erc20" ||
        record.previousUsdMicrodollars !== null)
    ) {
      return fail();
    }
    return Object.freeze({
      ...(poolQuote ? { source: "geckoterminal" as const } : {}),
      assetId: record.assetId,
      kind,
      phase: "priced" as const,
      currentUsdMicrodollars: canonicalPrice(record.currentUsdMicrodollars),
      previousUsdMicrodollars:
        record.previousUsdMicrodollars === null
          ? null
          : canonicalPrice(record.previousUsdMicrodollars),
    }) as AssetPortfolioPriceEntry;
  }
  if (record.phase === "unavailable") {
    if (record.reason !== "testnet" && record.reason !== "unsupported-chain") {
      return fail();
    }
    return Object.freeze({
      assetId: record.assetId,
      kind,
      phase: "unavailable" as const,
      reason: record.reason,
    });
  }
  return Object.freeze({
    assetId: record.assetId,
    kind,
    phase: record.phase,
  });
}

function fromInput(candidate: unknown): AssetPortfolioPriceObservation {
  const input = captureRecord(candidate, 3);
  requireExactKeys(input, ["chainId", "observedAtMs", "entries"]);
  const chainId = canonicalChainId(input.chainId);
  const observedAtMs = canonicalTime(input.observedAtMs);
  const entries = captureArray(input.entries).map((entry) =>
    canonicalEntry(entry, chainId),
  );
  if (
    entries[0]?.kind !== "native" ||
    new Set(entries.map((entry) => entry.assetId)).size !== entries.length
  ) {
    return fail();
  }
  const firstEntry = entries[0];
  if (firstEntry === undefined) return fail();
  const unavailable = firstEntry.phase === "unavailable";
  const unavailableReason =
    firstEntry.phase === "unavailable" ? firstEntry.reason : undefined;
  if (
    (observedAtMs === null) !== unavailable ||
    entries.some((entry) => (entry.phase === "unavailable") !== unavailable) ||
    (unavailable &&
      entries.some(
        (entry) =>
          entry.phase !== "unavailable" || entry.reason !== unavailableReason,
      ))
  ) {
    return fail();
  }
  return Object.freeze({
    kind: "asset-portfolio-price-observation" as const,
    version: 1 as const,
    chainId,
    source: entries.some(
      (entry) => entry.phase === "priced" && entry.source === "geckoterminal",
    )
      ? ("defillama-and-geckoterminal" as const)
      : ("defillama" as const),
    trust: "third-party-unverified" as const,
    observedAtMs,
    entries: Object.freeze(entries),
  });
}

export function createAssetPortfolioPriceObservation(
  input: AssetPortfolioPriceObservationInput,
): AssetPortfolioPriceObservation {
  return fromInput(input);
}

/** Rebuilds an exact, newly owned observation from retained evidence. */
export function revalidateAssetPortfolioPriceObservation(
  candidate: unknown,
): AssetPortfolioPriceObservation {
  const record = captureRecord(candidate, 8);
  requireExactKeys(record, [
    "kind",
    "version",
    "chainId",
    "source",
    "trust",
    "observedAtMs",
    "entries",
  ]);
  if (
    record.kind !== "asset-portfolio-price-observation" ||
    record.version !== 1 ||
    record.trust !== "third-party-unverified"
  ) {
    return fail();
  }
  const observation = fromInput({
    chainId: record.chainId,
    observedAtMs: record.observedAtMs,
    entries: record.entries,
  });
  return observation.source === record.source ? observation : fail();
}
