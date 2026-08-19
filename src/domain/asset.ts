import { getAddress, ZeroAddress } from "ethers";

import { canonicalizeEip155ChainId, type Eip155ChainId } from "./chain";

const MAX_ASSET_NAME_LENGTH = 128;
const MAX_ASSET_SYMBOL_LENGTH = 32;
const MAX_DATE_MILLISECONDS = 8_640_000_000_000_000;
const MAX_UINT256 = (1n << 256n) - 1n;
const ABI_UINT256_WORD = /^0x[0-9a-f]{64}$/;
const BLOCK_HASH = /^0x[0-9a-f]{64}$/;
const UNSAFE_TEXT = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u;

const DEFINITION_INPUT_KEYS = Object.freeze([
  "chainId",
  "contractAddress",
  "name",
  "symbol",
  "decimals",
] as const);
const DEFINITION_KEYS = Object.freeze([
  "kind",
  "assetId",
  "chainId",
  "contractAddress",
  "name",
  "symbol",
  "decimals",
  "metadataTrust",
] as const);
const SNAPSHOT_INPUT_KEYS = Object.freeze([
  "definition",
  "accountAddress",
  "baseUnits",
  "anchor",
  "retrievedAtMs",
] as const);
const ANCHOR_KEYS = Object.freeze(["number", "hash"] as const);

export type Erc20AssetId = `${Eip155ChainId}/erc20:${string}`;

export interface UnverifiedErc20AssetDefinitionInput {
  readonly chainId: string;
  readonly contractAddress: string;
  readonly name: string;
  readonly symbol: string;
  readonly decimals: number;
}

export interface Erc20AssetDefinition {
  readonly kind: "erc20";
  readonly assetId: Erc20AssetId;
  readonly chainId: Eip155ChainId;
  readonly contractAddress: string;
  readonly name: string;
  readonly symbol: string;
  readonly decimals: number;
  readonly metadataTrust: "local-unverified";
}

export interface Erc20BalanceAnchor {
  readonly number: bigint;
  readonly hash: `0x${string}`;
}

export interface Erc20BalanceSnapshotInput {
  readonly definition: Erc20AssetDefinition;
  readonly accountAddress: string;
  readonly baseUnits: bigint;
  readonly anchor: Erc20BalanceAnchor;
  readonly retrievedAtMs: number;
}

export interface Erc20BalanceSnapshot {
  readonly definition: Erc20AssetDefinition;
  readonly accountAddress: string;
  readonly baseUnits: bigint;
  readonly anchor: Erc20BalanceAnchor;
  readonly retrievedAtMs: number;
}

type ExactRecord = Record<string, unknown>;

function fail(message: string): never {
  throw new Error(`Invalid ERC-20 asset: ${message}`);
}

function captureExactRecord(
  input: unknown,
  expectedKeys: readonly string[],
  message: string,
): ExactRecord {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    fail(message);
  }

  try {
    const prototype = Object.getPrototypeOf(input);
    const keys = Reflect.ownKeys(input);
    if (
      (prototype !== Object.prototype && prototype !== null) ||
      keys.length !== expectedKeys.length ||
      keys.some((key) => typeof key !== "string" || !expectedKeys.includes(key))
    ) {
      fail(message);
    }

    const captured = Object.create(null) as ExactRecord;
    for (const key of expectedKeys) {
      const descriptor = Object.getOwnPropertyDescriptor(input, key);
      if (!descriptor?.enumerable || !("value" in descriptor)) fail(message);
      captured[key] = descriptor.value;
    }
    return captured;
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("Invalid ERC-20")) {
      throw error;
    }
    fail(message);
  }
}

function isNoncharacter(codePoint: number): boolean {
  return (
    (codePoint >= 0xfdd0 && codePoint <= 0xfdef) ||
    (codePoint & 0xffff) === 0xfffe ||
    (codePoint & 0xffff) === 0xffff
  );
}

function canonicalText(
  value: unknown,
  maximumCodePoints: number,
  message: string,
): string {
  if (
    typeof value !== "string" ||
    value.length > maximumCodePoints * 2 ||
    UNSAFE_TEXT.test(value)
  ) {
    fail(message);
  }
  const canonical = value.trim();
  const characters = Array.from(canonical);
  if (
    characters.length === 0 ||
    characters.length > maximumCodePoints ||
    characters.some((character) =>
      isNoncharacter(character.codePointAt(0) ?? 0),
    )
  ) {
    fail(message);
  }
  return canonical;
}

function canonicalDecimals(value: unknown): number {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 0 ||
    value > 255
  ) {
    fail("decimals");
  }
  return value;
}

function canonicalAddress(
  value: unknown,
  message: string,
  rejectZero: boolean,
): string {
  if (typeof value !== "string" || value.length !== 42) fail(message);
  let canonical: string;
  try {
    canonical = getAddress(value);
  } catch {
    fail(message);
  }
  if (canonical !== value || (rejectZero && canonical === ZeroAddress)) {
    fail(message);
  }
  return canonical;
}

function canonicalChainId(value: unknown): Eip155ChainId {
  try {
    return canonicalizeEip155ChainId(value);
  } catch {
    fail("chain id");
  }
}

function definitionFromCaptured(input: ExactRecord): Erc20AssetDefinition {
  const chainId = canonicalChainId(input.chainId);
  const contractAddress = canonicalAddress(
    input.contractAddress,
    "contract address",
    true,
  );
  return Object.freeze({
    kind: "erc20" as const,
    assetId:
      `${chainId}/erc20:${contractAddress.toLowerCase()}` as Erc20AssetId,
    chainId,
    contractAddress,
    name: canonicalText(input.name, MAX_ASSET_NAME_LENGTH, "name"),
    symbol: canonicalText(input.symbol, MAX_ASSET_SYMBOL_LENGTH, "symbol"),
    decimals: canonicalDecimals(input.decimals),
    metadataTrust: "local-unverified" as const,
  });
}

/** Create display metadata whose labels have no external trust assertion. */
export function createUnverifiedErc20AssetDefinition(
  input: UnverifiedErc20AssetDefinitionInput,
): Erc20AssetDefinition {
  return definitionFromCaptured(
    captureExactRecord(input, DEFINITION_INPUT_KEYS, "definition"),
  );
}

/** Rebuild a canonical, newly owned definition from an untrusted boundary. */
export function revalidateErc20AssetDefinition(
  input: unknown,
): Erc20AssetDefinition {
  const captured = captureExactRecord(input, DEFINITION_KEYS, "definition");
  const canonical = definitionFromCaptured(captured);
  if (
    captured.kind !== canonical.kind ||
    captured.assetId !== canonical.assetId ||
    captured.chainId !== canonical.chainId ||
    captured.contractAddress !== canonical.contractAddress ||
    captured.name !== canonical.name ||
    captured.symbol !== canonical.symbol ||
    captured.decimals !== canonical.decimals ||
    captured.metadataTrust !== canonical.metadataTrust
  ) {
    fail("definition");
  }
  return canonical;
}

/** Decode only one exact ABI-encoded uint256 word returned by balanceOf. */
export function parseErc20BalanceOfResult(value: unknown): bigint {
  if (
    typeof value !== "string" ||
    value.length !== 66 ||
    !ABI_UINT256_WORD.test(value)
  ) {
    fail("balanceOf result");
  }
  return BigInt(value);
}

function canonicalBaseUnits(value: unknown): bigint {
  if (typeof value !== "bigint" || value < 0n || value > MAX_UINT256) {
    fail("base units");
  }
  return value;
}

function canonicalAnchor(value: unknown): Erc20BalanceAnchor {
  const captured = captureExactRecord(value, ANCHOR_KEYS, "block anchor");
  const number = canonicalBaseUnits(captured.number);
  if (
    typeof captured.hash !== "string" ||
    captured.hash.length !== 66 ||
    !BLOCK_HASH.test(captured.hash)
  ) {
    fail("block anchor");
  }
  return Object.freeze({
    number,
    hash: captured.hash as `0x${string}`,
  });
}

function canonicalRetrievedAt(value: unknown): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    value > MAX_DATE_MILLISECONDS
  ) {
    fail("retrieval time");
  }
  return value;
}

function snapshotFromUnknown(input: unknown): Erc20BalanceSnapshot {
  const captured = captureExactRecord(
    input,
    SNAPSHOT_INPUT_KEYS,
    "balance snapshot",
  );
  return Object.freeze({
    definition: revalidateErc20AssetDefinition(captured.definition),
    accountAddress: canonicalAddress(
      captured.accountAddress,
      "account address",
      true,
    ),
    baseUnits: canonicalBaseUnits(captured.baseUnits),
    anchor: canonicalAnchor(captured.anchor),
    retrievedAtMs: canonicalRetrievedAt(captured.retrievedAtMs),
  });
}

/** Build a deeply frozen balance observation from strict public evidence. */
export function createErc20BalanceSnapshot(
  input: Erc20BalanceSnapshotInput,
): Erc20BalanceSnapshot {
  return snapshotFromUnknown(input);
}

/** Revalidate and newly own a snapshot received across an untrusted boundary. */
export function revalidateErc20BalanceSnapshot(
  input: unknown,
): Erc20BalanceSnapshot {
  return snapshotFromUnknown(input);
}
