import { AbiCoder, keccak256, toUtf8Bytes } from "ethers";

import {
  revalidateErc20AssetDefinition,
  type Erc20AssetDefinition,
} from "./asset";

const MAX_UINT256 = (1n << 256n) - 1n;
const MAX_DATE_MILLISECONDS = 8_640_000_000_000_000;
const HASH = /^0x[0-9a-f]{64}$/;
const FINGERPRINT_DOMAIN = "wren-custom-erc20-metadata-observation-v1";

const INPUT_KEYS = Object.freeze([
  "definition",
  "totalSupplyBaseUnits",
  "configFingerprint",
  "anchor",
  "observedAtMs",
] as const);
const OBSERVATION_KEYS = Object.freeze([
  "kind",
  "version",
  "confirmable",
  "definition",
  "metadataTrust",
  "source",
  "totalSupplyBaseUnits",
  "configFingerprint",
  "anchor",
  "observedAtMs",
  "evidenceFingerprint",
] as const);
const ANCHOR_KEYS = Object.freeze(["number", "hash"] as const);

export interface CustomErc20MetadataAnchor {
  readonly number: bigint;
  readonly hash: `0x${string}`;
}

export interface CustomErc20MetadataObservationInput {
  readonly definition: Erc20AssetDefinition;
  readonly totalSupplyBaseUnits: bigint;
  readonly configFingerprint: string;
  readonly anchor: CustomErc20MetadataAnchor;
  readonly observedAtMs: number;
}

/** Untrusted presentation evidence only; it cannot authorize persistence. */
export interface CustomErc20MetadataObservation {
  readonly kind: "custom-erc20-metadata-observation";
  readonly version: 1;
  readonly confirmable: false;
  readonly definition: Erc20AssetDefinition;
  readonly metadataTrust: "local-unverified";
  readonly source: "configured-rpc-observation";
  readonly totalSupplyBaseUnits: bigint;
  readonly configFingerprint: `0x${string}`;
  readonly anchor: CustomErc20MetadataAnchor;
  readonly observedAtMs: number;
  readonly evidenceFingerprint: `0x${string}`;
}

type ExactRecord = Record<string, unknown>;

function fail(message: string): never {
  throw new Error(`Invalid custom ERC-20 metadata: ${message}`);
}

function captureExactRecord(
  input: unknown,
  expectedKeys: readonly string[],
  message: string,
): ExactRecord {
  if (!input || typeof input !== "object" || Array.isArray(input))
    fail(message);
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
      error.message.startsWith("Invalid custom ERC-20 metadata")
    ) {
      throw error;
    }
    fail(message);
  }
}

function canonicalUint256(value: unknown, message: string): bigint {
  if (typeof value !== "bigint" || value < 0n || value > MAX_UINT256) {
    fail(message);
  }
  return value;
}

function canonicalHash(value: unknown, message: string): `0x${string}` {
  if (typeof value !== "string" || value.length !== 66 || !HASH.test(value)) {
    fail(message);
  }
  return value as `0x${string}`;
}

function canonicalAnchor(value: unknown): CustomErc20MetadataAnchor {
  const captured = captureExactRecord(value, ANCHOR_KEYS, "anchor");
  return Object.freeze({
    number: canonicalUint256(captured.number, "anchor"),
    hash: canonicalHash(captured.hash, "anchor"),
  });
}

function canonicalTime(value: unknown): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    value > MAX_DATE_MILLISECONDS
  ) {
    fail("observation time");
  }
  return value;
}

function evidenceFingerprint(
  definition: Erc20AssetDefinition,
  totalSupplyBaseUnits: bigint,
  configFingerprint: `0x${string}`,
  anchor: CustomErc20MetadataAnchor,
  observedAtMs: number,
): `0x${string}` {
  const encoded = AbiCoder.defaultAbiCoder().encode(
    [
      "string",
      "string",
      "uint8",
      "bool",
      "string",
      "string",
      "string",
      "string",
      "address",
      "string",
      "string",
      "uint8",
      "uint256",
      "bytes32",
      "uint256",
      "bytes32",
      "uint256",
    ],
    [
      FINGERPRINT_DOMAIN,
      "custom-erc20-metadata-observation",
      1,
      false,
      "local-unverified",
      "configured-rpc-observation",
      definition.assetId,
      definition.chainId,
      definition.contractAddress,
      definition.name,
      definition.symbol,
      definition.decimals,
      totalSupplyBaseUnits,
      configFingerprint,
      anchor.number,
      anchor.hash,
      observedAtMs,
    ],
  );
  return keccak256(encoded) as `0x${string}`;
}

function fromCaptured(captured: ExactRecord): CustomErc20MetadataObservation {
  const definition = revalidateErc20AssetDefinition(captured.definition);
  const totalSupplyBaseUnits = canonicalUint256(
    captured.totalSupplyBaseUnits,
    "total supply",
  );
  const configFingerprint = canonicalHash(
    captured.configFingerprint,
    "configuration fingerprint",
  );
  const anchor = canonicalAnchor(captured.anchor);
  const observedAtMs = canonicalTime(captured.observedAtMs);
  const fingerprint = evidenceFingerprint(
    definition,
    totalSupplyBaseUnits,
    configFingerprint,
    anchor,
    observedAtMs,
  );
  return Object.freeze({
    kind: "custom-erc20-metadata-observation" as const,
    version: 1 as const,
    confirmable: false as const,
    definition,
    metadataTrust: "local-unverified" as const,
    source: "configured-rpc-observation" as const,
    totalSupplyBaseUnits,
    configFingerprint,
    anchor,
    observedAtMs,
    evidenceFingerprint: fingerprint,
  });
}

/** Builds newly owned, non-authorizing evidence from strict RPC observations. */
export function createCustomErc20MetadataObservation(
  input: CustomErc20MetadataObservationInput,
): CustomErc20MetadataObservation {
  return fromCaptured(
    captureExactRecord(input, INPUT_KEYS, "observation input"),
  );
}

/** Revalidates retained evidence without accepting forged fixed fields. */
export function revalidateCustomErc20MetadataObservation(
  input: unknown,
): CustomErc20MetadataObservation {
  const captured = captureExactRecord(input, OBSERVATION_KEYS, "observation");
  const canonical = fromCaptured(captured);
  if (
    captured.kind !== canonical.kind ||
    captured.version !== canonical.version ||
    captured.confirmable !== canonical.confirmable ||
    captured.metadataTrust !== canonical.metadataTrust ||
    captured.source !== canonical.source ||
    captured.evidenceFingerprint !== canonical.evidenceFingerprint
  ) {
    fail("observation");
  }
  return canonical;
}

/** Exact UTF-8 byte count used by the bounded RPC decoder. */
export function customErc20MetadataUtf8Length(value: string): number {
  return toUtf8Bytes(value).length;
}
