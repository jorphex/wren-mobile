import { getAddress } from "ethers";

import {
  canonicalizeEip155ChainId,
  type Eip155ChainId,
  MAX_NATIVE_CURRENCY_SYMBOL_LENGTH,
} from "./chain";

const ETHEREUM_QUANTITY = /^0x(?:0|[1-9a-f][0-9a-f]*)$/;
const DANGEROUS_TEXT = /[\p{Cc}\p{Cf}]/u;
const MAX_UINT256 = (1n << 256n) - 1n;
const MAX_DATE_MILLISECONDS = 8_640_000_000_000_000;

const BLOCK_TAGS = [
  "latest",
  "safe",
  "finalized",
  "pending",
  "earliest",
] as const;

export type EthereumBlockTag = (typeof BLOCK_TAGS)[number];
export type EthereumBlockReferenceInput = EthereumBlockTag | `0x${string}`;

export type EthereumBlockReference =
  | Readonly<{ kind: "tag"; tag: EthereumBlockTag }>
  | Readonly<{ kind: "number"; number: bigint }>;

export interface NativeBalanceSnapshotInput {
  readonly address: string;
  readonly chainId: string;
  /** The unmodified JSON-RPC QUANTITY returned by `eth_getBalance`. */
  readonly quantity: unknown;
  readonly currencySymbol: string;
  readonly currencyDecimals: number;
  /** The block tag or number used for the request. */
  readonly block: EthereumBlockReferenceInput;
  /** Integer Unix time in milliseconds captured after the response arrived. */
  readonly retrievedAtMs: number;
}

export interface NativeBalanceSnapshot {
  readonly address: string;
  readonly chainId: Eip155ChainId;
  readonly baseUnits: bigint;
  readonly currencySymbol: string;
  readonly currencyDecimals: number;
  readonly block: EthereumBlockReference;
  readonly retrievedAtMs: number;
}

function fail(message: string): never {
  throw new Error(`Invalid native balance snapshot: ${message}`);
}

/** Parse only canonical Ethereum JSON-RPC QUANTITY values bounded to uint256. */
export function parseEthereumQuantity(value: unknown): bigint {
  if (
    typeof value !== "string" ||
    value.length > 66 ||
    !ETHEREUM_QUANTITY.test(value)
  ) {
    throw new Error("Invalid Ethereum quantity");
  }

  const parsed = BigInt(value);
  if (parsed > MAX_UINT256) {
    throw new Error("Invalid Ethereum quantity");
  }
  return parsed;
}

function readExactInput(input: unknown): Record<string, unknown> {
  if (input === null || typeof input !== "object") fail("input");

  let prototype: object | null;
  let keys: readonly PropertyKey[];
  try {
    prototype = Object.getPrototypeOf(input) as object | null;
    keys = Reflect.ownKeys(input);
  } catch {
    fail("input");
  }
  if (prototype !== Object.prototype && prototype !== null) fail("input");

  const expected = new Set([
    "address",
    "chainId",
    "quantity",
    "currencySymbol",
    "currencyDecimals",
    "block",
    "retrievedAtMs",
  ]);
  if (
    keys.length !== expected.size ||
    keys.some((key) => typeof key !== "string" || !expected.has(key))
  ) {
    fail("fields");
  }

  const result: Record<string, unknown> = Object.create(null) as Record<
    string,
    unknown
  >;
  for (const key of expected) {
    let descriptor: PropertyDescriptor | undefined;
    try {
      descriptor = Object.getOwnPropertyDescriptor(input, key);
    } catch {
      fail("input");
    }
    if (!descriptor || !("value" in descriptor) || !descriptor.enumerable) {
      fail("fields");
    }
    result[key] = descriptor.value;
  }
  return result;
}

function canonicalizeCurrencySymbol(value: unknown): string {
  if (typeof value !== "string" || DANGEROUS_TEXT.test(value)) {
    fail("currency symbol");
  }
  const symbol = value.trim();
  const length = Array.from(symbol).length;
  if (length === 0 || length > MAX_NATIVE_CURRENCY_SYMBOL_LENGTH) {
    fail("currency symbol");
  }
  return symbol;
}

function canonicalizeDecimals(value: unknown): number {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 0 ||
    value > 255
  ) {
    fail("currency decimals");
  }
  return value;
}

function canonicalizeBlock(value: unknown): EthereumBlockReference {
  if (
    typeof value === "string" &&
    (BLOCK_TAGS as readonly string[]).includes(value)
  ) {
    return Object.freeze({ kind: "tag", tag: value as EthereumBlockTag });
  }
  try {
    return Object.freeze({
      kind: "number",
      number: parseEthereumQuantity(value),
    });
  } catch {
    fail("block reference");
  }
}

/**
 * Revalidate an RPC result and its public request context at the domain edge.
 * Exact fields are required so an untrusted transport object cannot silently
 * smuggle stale or ambiguous metadata into a snapshot.
 */
export function createNativeBalanceSnapshot(
  input: NativeBalanceSnapshotInput,
): NativeBalanceSnapshot {
  const candidate = readExactInput(input);
  if (typeof candidate.address !== "string") fail("account address");

  let address: string;
  try {
    address = getAddress(candidate.address.trim());
  } catch {
    fail("account address");
  }

  let chainId: Eip155ChainId;
  try {
    chainId = canonicalizeEip155ChainId(candidate.chainId);
  } catch {
    fail("chain id");
  }

  let baseUnits: bigint;
  try {
    baseUnits = parseEthereumQuantity(candidate.quantity);
  } catch {
    fail("quantity");
  }

  if (
    !Number.isSafeInteger(candidate.retrievedAtMs) ||
    (candidate.retrievedAtMs as number) < 0 ||
    (candidate.retrievedAtMs as number) > MAX_DATE_MILLISECONDS
  ) {
    fail("retrieval time");
  }

  return Object.freeze({
    address,
    chainId,
    baseUnits,
    currencySymbol: canonicalizeCurrencySymbol(candidate.currencySymbol),
    currencyDecimals: canonicalizeDecimals(candidate.currencyDecimals),
    block: canonicalizeBlock(candidate.block),
    retrievedAtMs: candidate.retrievedAtMs as number,
  });
}

/** Render a uint256 base-unit amount exactly, trimming only redundant zeroes. */
export function formatBaseUnits(baseUnits: bigint, decimals: number): string {
  if (
    typeof baseUnits !== "bigint" ||
    baseUnits < 0n ||
    baseUnits > MAX_UINT256
  ) {
    throw new Error("Invalid base-unit value");
  }
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 255) {
    throw new Error("Invalid currency decimals");
  }
  if (decimals === 0) return baseUnits.toString();

  const scale = 10n ** BigInt(decimals);
  const whole = baseUnits / scale;
  const remainder = baseUnits % scale;
  if (remainder === 0n) return whole.toString();

  const fraction = remainder
    .toString()
    .padStart(decimals, "0")
    .replace(/0+$/, "");
  return `${whole}.${fraction}`;
}
