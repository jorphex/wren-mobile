import { getAddress, ZeroAddress } from "ethers";

import {
  EARN_CATALOG_VERSION,
  getEarnVariants,
  getEarnVault,
  type EarnChainId,
  type EarnVariantId,
} from "./earn";

const INPUT_KEYS = Object.freeze([
  "vaultId",
  "accountAddress",
  "assetBalanceWord",
  "variants",
  "anchor",
  "retrievedAtMs",
] as const);
const VARIANT_INPUT_KEYS = Object.freeze([
  "id",
  "sharesWord",
  "assetsWord",
  "cooldown",
] as const);
const COOLDOWN_INPUT_KEYS = Object.freeze([
  "cooldownDurationWord",
  "withdrawalWindowWord",
  "statusWords",
] as const);
const ANCHOR_INPUT_KEYS = Object.freeze(["number", "hash"] as const);
const ABI_WORD = /^0x[0-9a-f]{64}$/;
const ABI_THREE_WORDS = /^0x[0-9a-f]{192}$/;
const QUANTITY = /^0x(?:0|[1-9a-f][0-9a-f]*)$/;
const HASH = /^0x[0-9a-f]{64}$/;
const VAULT_ID = /^(ethereum|base|katana)-[a-z0-9-]+$/;
const MAX_VAULT_ID_LENGTH = 128;
const MAX_DATE_MILLISECONDS = 8_640_000_000_000_000;
const MAX_UINT256 = (1n << 256n) - 1n;
const MAX_SAFE_INTEGER_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);

export type EarnCooldownStatus =
  "none" | "cooling-down" | "withdrawal-window" | "expired";

export interface EarnPositionCooldownEvidenceInput {
  readonly cooldownDurationWord: string;
  readonly withdrawalWindowWord: string;
  readonly statusWords: string;
}

export interface EarnPositionVariantEvidenceInput {
  readonly id: string;
  readonly sharesWord: string;
  readonly assetsWord: string;
  readonly cooldown: EarnPositionCooldownEvidenceInput | null;
}

export interface EarnVaultPositionEvidenceInput {
  readonly vaultId: string;
  readonly accountAddress: string;
  readonly assetBalanceWord: string;
  readonly variants: readonly EarnPositionVariantEvidenceInput[];
  readonly anchor: Readonly<{
    readonly number: string;
    readonly hash: string;
  }>;
  readonly retrievedAtMs: number;
}

export interface EarnPositionCooldown {
  readonly status: EarnCooldownStatus;
  readonly sharesBaseUnits: bigint;
  readonly cooldownEnd: bigint;
  readonly windowEnd: bigint;
  readonly cooldownDuration: bigint;
  readonly withdrawalWindow: bigint;
}

export interface EarnVaultPositionVariant {
  readonly id: EarnVariantId;
  readonly address: `0x${string}`;
  readonly assetAddress: `0x${string}`;
  readonly sharesBaseUnits: bigint;
  readonly assetsBaseUnits: bigint;
  readonly cooldown: EarnPositionCooldown | null;
}

export interface EarnVaultPositionSnapshot {
  readonly kind: "yearn-vault-position";
  readonly catalogVersion: typeof EARN_CATALOG_VERSION;
  readonly vaultId: string;
  readonly chainId: EarnChainId;
  readonly vaultAddress: `0x${string}`;
  readonly accountAddress: string;
  readonly assetAddress: `0x${string}`;
  readonly assetBalanceBaseUnits: bigint;
  readonly variants: readonly EarnVaultPositionVariant[];
  readonly hasPosition: boolean;
  readonly anchor: Readonly<{
    readonly number: bigint;
    readonly hash: `0x${string}`;
  }>;
  readonly retrievedAtMs: number;
}

type ExactRecord = Record<string, unknown>;

function fail(message: string): never {
  throw new Error(`Invalid Earn position evidence: ${message}`);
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
    if (
      error instanceof Error &&
      error.message.startsWith("Invalid Earn position evidence:")
    ) {
      throw error;
    }
    fail(message);
  }
}

function captureExactArray(
  input: unknown,
  expectedLength: number,
  message: string,
): readonly unknown[] {
  if (!Array.isArray(input) || expectedLength < 1 || expectedLength > 3) {
    fail(message);
  }
  try {
    if (Object.getPrototypeOf(input) !== Array.prototype) fail(message);
    const lengthDescriptor = Object.getOwnPropertyDescriptor(input, "length");
    if (
      !lengthDescriptor ||
      lengthDescriptor.enumerable ||
      !("value" in lengthDescriptor) ||
      lengthDescriptor.value !== expectedLength
    ) {
      fail(message);
    }
    const keys = Reflect.ownKeys(input);
    if (
      keys.length !== expectedLength + 1 ||
      keys.some(
        (key) =>
          key !== "length" &&
          (typeof key !== "string" ||
            !/^(?:0|[1-9][0-9]*)$/.test(key) ||
            Number(key) >= expectedLength),
      )
    ) {
      fail(message);
    }
    const captured: unknown[] = [];
    for (let index = 0; index < expectedLength; index += 1) {
      const descriptor = Object.getOwnPropertyDescriptor(input, String(index));
      if (!descriptor?.enumerable || !("value" in descriptor)) fail(message);
      captured.push(descriptor.value);
    }
    return Object.freeze(captured);
  } catch (error) {
    if (
      error instanceof Error &&
      error.message.startsWith("Invalid Earn position evidence:")
    ) {
      throw error;
    }
    fail(message);
  }
}

/** Parses one exact lowercase ABI uint256 word without permissive padding. */
export function parseEarnPositionUint256Word(value: unknown): bigint {
  if (
    typeof value !== "string" ||
    value.length !== 66 ||
    !ABI_WORD.test(value)
  ) {
    fail("uint256 word");
  }
  return BigInt(value);
}

/** Parses the exact three-word public result from getCooldownStatus(address). */
export function parseEarnPositionCooldownStatusWords(
  value: unknown,
): readonly [bigint, bigint, bigint] {
  if (
    typeof value !== "string" ||
    value.length !== 194 ||
    !ABI_THREE_WORDS.test(value)
  ) {
    fail("cooldown status words");
  }
  return Object.freeze([
    BigInt(`0x${value.slice(2, 66)}`),
    BigInt(`0x${value.slice(66, 130)}`),
    BigInt(`0x${value.slice(130, 194)}`),
  ]);
}

function canonicalAddress(value: unknown): string {
  if (typeof value !== "string" || value.length !== 42) fail("account address");
  try {
    const canonical = getAddress(value);
    if (canonical !== value || canonical === ZeroAddress)
      fail("account address");
    return canonical;
  } catch (error) {
    if (
      error instanceof Error &&
      error.message.startsWith("Invalid Earn position evidence:")
    ) {
      throw error;
    }
    fail("account address");
  }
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

function canonicalAnchor(value: unknown): Readonly<{
  number: bigint;
  hash: `0x${string}`;
}> {
  const captured = captureExactRecord(value, ANCHOR_INPUT_KEYS, "block anchor");
  if (
    typeof captured.number !== "string" ||
    captured.number.length > 66 ||
    !QUANTITY.test(captured.number) ||
    typeof captured.hash !== "string" ||
    captured.hash.length !== 66 ||
    !HASH.test(captured.hash)
  ) {
    fail("block anchor");
  }
  const number = BigInt(captured.number);
  if (number > MAX_UINT256) fail("block anchor");
  return Object.freeze({
    number,
    hash: captured.hash as `0x${string}`,
  });
}

function canonicalVaultId(value: unknown): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > MAX_VAULT_ID_LENGTH ||
    !VAULT_ID.test(value) ||
    getEarnVault(value) === undefined
  ) {
    fail("vault id");
  }
  return value;
}

function freezeCooldown(
  candidate: unknown,
  retrievedAtMs: number,
): EarnPositionCooldown {
  const captured = captureExactRecord(
    candidate,
    COOLDOWN_INPUT_KEYS,
    "cooldown evidence",
  );
  const cooldownDuration = parseEarnPositionUint256Word(
    captured.cooldownDurationWord,
  );
  const withdrawalWindow = parseEarnPositionUint256Word(
    captured.withdrawalWindowWord,
  );
  const [cooldownEnd, windowEnd, sharesBaseUnits] =
    parseEarnPositionCooldownStatusWords(captured.statusWords);
  if (
    cooldownEnd > MAX_SAFE_INTEGER_BIGINT ||
    windowEnd > MAX_SAFE_INTEGER_BIGINT ||
    cooldownDuration > MAX_SAFE_INTEGER_BIGINT ||
    withdrawalWindow > MAX_SAFE_INTEGER_BIGINT
  ) {
    fail("cooldown time range");
  }
  if (windowEnd < cooldownEnd) fail("cooldown time order");
  const nowSeconds = BigInt(Math.floor(retrievedAtMs / 1_000));
  const status: EarnCooldownStatus =
    sharesBaseUnits === 0n
      ? "none"
      : nowSeconds < cooldownEnd
        ? "cooling-down"
        : nowSeconds <= windowEnd
          ? "withdrawal-window"
          : "expired";
  return Object.freeze({
    status,
    sharesBaseUnits,
    cooldownEnd,
    windowEnd,
    cooldownDuration,
    withdrawalWindow,
  });
}

/**
 * Reduces exact public RPC evidence into a catalog-bound Yearn position. The
 * constructor never accepts remote labels, addresses, decimals, or variants.
 */
export function createEarnVaultPositionSnapshot(
  input: EarnVaultPositionEvidenceInput,
): EarnVaultPositionSnapshot {
  const captured = captureExactRecord(input, INPUT_KEYS, "position input");
  const vaultId = canonicalVaultId(captured.vaultId);
  const vault = getEarnVault(vaultId);
  const policies = getEarnVariants(vaultId);
  if (!vault || !policies) fail("vault policy");
  const accountAddress = canonicalAddress(captured.accountAddress);
  const retrievedAtMs = canonicalRetrievedAt(captured.retrievedAtMs);
  const assetBalanceBaseUnits = parseEarnPositionUint256Word(
    captured.assetBalanceWord,
  );
  const evidence = captureExactArray(
    captured.variants,
    policies.length,
    "variant evidence",
  );
  const variants = evidence.map((candidate, index) => {
    const policy = policies[index];
    if (!policy) fail("variant policy");
    const record = captureExactRecord(
      candidate,
      VARIANT_INPUT_KEYS,
      "variant evidence",
    );
    if (record.id !== policy.id) fail("variant identity");
    const sharesBaseUnits = parseEarnPositionUint256Word(record.sharesWord);
    const assetsBaseUnits = parseEarnPositionUint256Word(record.assetsWord);
    if (sharesBaseUnits === 0n && assetsBaseUnits !== 0n) {
      fail("zero-share assets");
    }
    const expectsCooldown = vault.kind === "yvUSD" && policy.id === "locked";
    if (expectsCooldown !== (record.cooldown !== null)) {
      fail("cooldown shape");
    }
    const cooldown = expectsCooldown
      ? freezeCooldown(record.cooldown, retrievedAtMs)
      : null;
    return Object.freeze({
      id: policy.id,
      address: policy.address,
      assetAddress: policy.asset.address,
      sharesBaseUnits,
      assetsBaseUnits,
      cooldown,
    });
  });
  const hasPosition = variants.some(
    (variant) =>
      variant.sharesBaseUnits !== 0n ||
      (variant.cooldown?.sharesBaseUnits ?? 0n) !== 0n,
  );
  return Object.freeze({
    kind: "yearn-vault-position",
    catalogVersion: EARN_CATALOG_VERSION,
    vaultId: vault.id,
    chainId: vault.chainId,
    vaultAddress: vault.address,
    accountAddress,
    assetAddress: vault.asset.address,
    assetBalanceBaseUnits,
    variants: Object.freeze(variants),
    hasPosition,
    anchor: canonicalAnchor(captured.anchor),
    retrievedAtMs,
  });
}
