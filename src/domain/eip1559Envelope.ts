import { getAddress, keccak256, toUtf8Bytes, Transaction } from "ethers";

import { canonicalizeEip155ChainId, type Eip155ChainId } from "./chain";
import { OP_STACK_GAS_PRICE_ORACLE } from "./opStackFee";
import {
  MAX_CONTRACT_CALL_DATA_BYTES,
  MAX_CONTRACT_CALL_TRANSACTION_BYTES,
} from "./contractCallLimits";

/** The sole general-purpose transaction envelope selected for Phase 1. */
export const EIP1559_ENVELOPE_PROFILE = "eip1559-envelope-type2-v1" as const;
export const MAX_EIP1559_ENVELOPE_DATA_BYTES = MAX_CONTRACT_CALL_DATA_BYTES;
export const MAX_EIP1559_ENVELOPE_UNSIGNED_BYTES =
  MAX_CONTRACT_CALL_TRANSACTION_BYTES;
export const MAX_EIP1559_ENVELOPE_GAS_LIMIT = 12_500_000n;
export const MAX_EIP1559_ENVELOPE_FEE_PER_GAS = 9_999_000_000_000n;
/** More candidates fail closed rather than omitting a known same-nonce fee floor. */
export const MAX_REPLACEMENT_COMPETITORS = 32;
export const MAX_REPLACEMENT_EVIDENCE_TTL_MS = 60_000;

const MAX_UINT256 = (1n << 256n) - 1n;
const MAX_SAFE_INTEGER_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);
const MAX_DATE_MILLISECONDS = 8_640_000_000_000_000;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const DATA = /^0x(?:[0-9a-fA-F]{2})*$/;
const HASH = /^0x[0-9a-f]{64}$/;
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

export type Eip1559EnvelopeFailureCode =
  | "invalid-envelope"
  | "serialization-invalid"
  | "invalid-fee-edit"
  | "invalid-replacement"
  | "replacement-unavailable"
  | "original-receipt-present"
  | "original-nonce-advanced"
  | "replacement-candidates-unavailable"
  | "cancellation-gas-unavailable"
  | "replacement-already-pending"
  | "replacement-submission-uncertain"
  | "replacement-fees-too-low"
  | "replacement-fees-unavailable"
  | "replacement-evidence-changed";

export class Eip1559EnvelopeError extends Error {
  constructor(readonly code: Eip1559EnvelopeFailureCode) {
    super(code);
    this.name = "Eip1559EnvelopeError";
  }
}

/** All fields are native integers; RPC adapters choose their own wire encoding. */
export interface Eip1559EnvelopeInput {
  readonly chainId: string;
  readonly nonce: bigint;
  /** Null encodes the empty destination of contract creation. */
  readonly to: string | null;
  readonly value: bigint;
  readonly data: `0x${string}`;
  readonly gasLimit: bigint;
  readonly maxFeePerGas: bigint;
  readonly maxPriorityFeePerGas: bigint;
}

export interface Eip1559Envelope {
  readonly kind: "eip1559-envelope";
  readonly profile: typeof EIP1559_ENVELOPE_PROFILE;
  readonly chainId: Eip155ChainId;
  readonly nonce: bigint;
  readonly to: string | null;
  readonly value: bigint;
  readonly data: `0x${string}`;
  readonly gasLimit: bigint;
  readonly maxFeePerGas: bigint;
  readonly maxPriorityFeePerGas: bigint;
  readonly maximumFee: bigint;
  readonly maximumCost: bigint;
  readonly accessList: readonly [];
  readonly unsignedSerialized: `0x02${string}`;
  readonly fingerprint: `0x${string}`;
}

export interface Eip1559FeeEditInput {
  readonly maxFeePerGas: bigint;
  readonly maxPriorityFeePerGas: bigint;
}

export interface Eip1559ReplacementFeeMarket {
  /** Conservative configured-RPC EIP-1559 base-fee ceiling. */
  readonly maxBaseFeePerGas: bigint;
  readonly maxPriorityFeePerGas: bigint;
}

/** Durable local replacement lifecycle, never a conclusion about chain state. */
export type Eip1559ReplacementLifecycle =
  "available" | "already-pending" | "submission-uncertain";

export interface Eip1559ReplacementIntentInput {
  readonly kind: "speed-up" | "cancel";
  /** Exact durable signed transaction hash of the locally persisted original. */
  readonly originalHash: `0x${string}`;
  /** Exact locally persisted type-2 unsigned original; no dapp-only inputs. */
  readonly original: Eip1559Envelope | Eip1559EnvelopeInput;
  readonly signer: string;
  readonly configFingerprint: `0x${string}`;
  readonly observedAtMs: number;
  readonly expiresAtMs: number;
  /**
   * Application-normalized configured-RPC receipt presence. Only null admits
   * an attempt; this domain object intentionally does not claim receipt data.
   */
  readonly originalReceipt: null | "present";
  /** Configured-RPC `latest` nonce for the original signer. */
  readonly latestNonce: bigint;
  /** A durable local submission state for a prior replacement attempt. */
  readonly replacementLifecycle: Eip1559ReplacementLifecycle;
  /** Every locally known live type-2 same-nonce candidate, including original. */
  readonly liveSameNonce: readonly (Eip1559Envelope | Eip1559EnvelopeInput)[];
  readonly market: Eip1559ReplacementFeeMarket;
  /** Fresh configured-RPC estimate for cancellation's self-transfer envelope. */
  readonly cancellationGasLimit?: bigint;
  /** Exact chain-specific fee evidence for this candidate set and replacement. */
  readonly additionalFee: Eip1559ReplacementAdditionalFeeEvidenceInput;
}

export type Eip1559ReplacementAdditionalFeeEvidenceInput =
  | Readonly<{ readonly kind: "none" }>
  | Readonly<{
      readonly kind: "op-stack-l1-fee";
      readonly oracle: typeof OP_STACK_GAS_PRICE_ORACLE;
      readonly candidates: readonly Readonly<{
        readonly unsignedTransaction: `0x02${string}`;
        readonly l1Fee: bigint;
      }>[];
      readonly replacement: Readonly<{
        readonly unsignedTransaction: `0x02${string}`;
        readonly l1Fee: bigint;
      }>;
    }>;

export type Eip1559ReplacementAdditionalFeeEvidence =
  Eip1559ReplacementAdditionalFeeEvidenceInput;

export interface Eip1559ReplacementIntent {
  readonly kind: "eip1559-replacement-intent";
  readonly profile: typeof EIP1559_ENVELOPE_PROFILE;
  readonly replacementKind: "speed-up" | "cancel";
  /** Always an attempt: only a matching receipt can establish its effect. */
  readonly semantics: "attempt-only";
  /** This snapshot was only admitted while no replacement attempt was live. */
  readonly replacementLifecycle: "available";
  readonly originalHash: `0x${string}`;
  readonly signer: string;
  readonly configFingerprint: `0x${string}`;
  readonly observedAtMs: number;
  readonly expiresAtMs: number;
  /** The exact persisted original used to prove same-nonce payload preservation. */
  readonly original: Eip1559Envelope;
  readonly originalFingerprint: `0x${string}`;
  readonly candidateFingerprints: readonly `0x${string}`[];
  /** Fresh configured-RPC fee-market evidence used for this independent review. */
  readonly market: Readonly<Eip1559ReplacementFeeMarket>;
  readonly envelope: Eip1559Envelope;
  readonly additionalFee: Eip1559ReplacementAdditionalFeeEvidence;
  readonly fingerprint: `0x${string}`;
}

type ExactRecord = Record<string, unknown>;

function fail(code: Eip1559EnvelopeFailureCode): never {
  throw new Eip1559EnvelopeError(code);
}

function exactRecord(
  candidate: unknown,
  keys: readonly string[],
  code: Eip1559EnvelopeFailureCode,
): ExactRecord {
  try {
    if (
      !candidate ||
      typeof candidate !== "object" ||
      Array.isArray(candidate)
    ) {
      fail(code);
    }
    const prototype = Object.getPrototypeOf(candidate);
    const ownKeys = Reflect.ownKeys(candidate);
    if (
      (prototype !== Object.prototype && prototype !== null) ||
      ownKeys.length !== keys.length ||
      ownKeys.some((key) => typeof key !== "string" || !keys.includes(key))
    ) {
      fail(code);
    }
    const result = Object.create(null) as ExactRecord;
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(candidate, key);
      if (!descriptor?.enumerable || !("value" in descriptor)) fail(code);
      result[key] = descriptor.value;
    }
    return result;
  } catch {
    fail(code);
  }
}

function exactArray(
  candidate: unknown,
  minimum: number,
  maximum: number,
  code: Eip1559EnvelopeFailureCode,
): readonly unknown[] {
  try {
    if (
      !Array.isArray(candidate) ||
      Object.getPrototypeOf(candidate) !== Array.prototype
    ) {
      fail(code);
    }
    const lengthDescriptor = Object.getOwnPropertyDescriptor(
      candidate,
      "length",
    );
    if (
      !lengthDescriptor ||
      !("value" in lengthDescriptor) ||
      lengthDescriptor.enumerable ||
      !Number.isSafeInteger(lengthDescriptor.value) ||
      lengthDescriptor.value < minimum ||
      lengthDescriptor.value > maximum
    ) {
      fail(code);
    }
    const length = lengthDescriptor.value as number;
    const ownKeys = Reflect.ownKeys(candidate);
    if (
      ownKeys.length !== length + 1 ||
      !ownKeys.includes("length") ||
      ownKeys.some(
        (key) =>
          typeof key !== "string" ||
          (key !== "length" &&
            (!/^(?:0|[1-9][0-9]*)$/.test(key) || Number(key) >= length)),
      )
    ) {
      fail(code);
    }
    const result: unknown[] = [];
    for (let index = 0; index < length; index += 1) {
      const descriptor = Object.getOwnPropertyDescriptor(
        candidate,
        String(index),
      );
      if (!descriptor?.enumerable || !("value" in descriptor)) fail(code);
      result.push(descriptor.value);
    }
    return result;
  } catch {
    fail(code);
  }
}

function uint256(value: unknown, code: Eip1559EnvelopeFailureCode): bigint {
  if (typeof value !== "bigint" || value < 0n || value > MAX_UINT256)
    fail(code);
  return value;
}

function positive(
  value: unknown,
  maximum: bigint,
  code: Eip1559EnvelopeFailureCode,
): bigint {
  const parsed = uint256(value, code);
  if (parsed === 0n || parsed > maximum) fail(code);
  return parsed;
}

function canonicalAddress(
  value: unknown,
  code: Eip1559EnvelopeFailureCode,
): string {
  if (typeof value !== "string" || !ADDRESS.test(value)) fail(code);
  try {
    const address = getAddress(value);
    if (address === ZERO_ADDRESS) fail(code);
    return address;
  } catch {
    fail(code);
  }
}

function canonicalChain(
  value: unknown,
  code: Eip1559EnvelopeFailureCode,
): Eip155ChainId {
  try {
    const chainId = canonicalizeEip155ChainId(value);
    if (BigInt(chainId.slice("eip155:".length)) > MAX_SAFE_INTEGER_BIGINT) {
      fail(code);
    }
    return chainId;
  } catch {
    fail(code);
  }
}

function canonicalData(
  value: unknown,
  code: Eip1559EnvelopeFailureCode,
): `0x${string}` {
  if (
    typeof value !== "string" ||
    value.length > MAX_EIP1559_ENVELOPE_DATA_BYTES * 2 + 2 ||
    !DATA.test(value)
  ) {
    fail(code);
  }
  return value.toLowerCase() as `0x${string}`;
}

function fingerprint(parts: readonly string[]): `0x${string}` {
  return keccak256(toUtf8Bytes(parts.join("\u0000"))) as `0x${string}`;
}

function envelopeFingerprint(
  value: Omit<Eip1559Envelope, "fingerprint">,
): `0x${string}` {
  return fingerprint([
    "wren.eip1559-envelope.v1",
    value.profile,
    value.chainId,
    value.nonce.toString(),
    value.to ?? "",
    value.value.toString(),
    value.data,
    value.gasLimit.toString(),
    value.maxFeePerGas.toString(),
    value.maxPriorityFeePerGas.toString(),
    value.maximumFee.toString(),
    value.maximumCost.toString(),
    value.unsignedSerialized,
  ]);
}

function serialize(value: {
  chainId: Eip155ChainId;
  nonce: bigint;
  to: string | null;
  value: bigint;
  data: `0x${string}`;
  gasLimit: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
}): `0x02${string}` {
  try {
    const serialized = Transaction.from({
      type: 2,
      chainId: Number(BigInt(value.chainId.slice("eip155:".length))),
      nonce: Number(value.nonce),
      to: value.to,
      value: value.value,
      data: value.data,
      gasLimit: value.gasLimit,
      maxFeePerGas: value.maxFeePerGas,
      maxPriorityFeePerGas: value.maxPriorityFeePerGas,
      accessList: [],
    }).unsignedSerialized;
    if (
      typeof serialized !== "string" ||
      !/^0x02(?:[0-9a-f]{2})+$/u.test(serialized) ||
      (serialized.length - 2) / 2 > MAX_EIP1559_ENVELOPE_UNSIGNED_BYTES
    ) {
      fail("serialization-invalid");
    }
    return serialized as `0x02${string}`;
  } catch (error) {
    if (error instanceof Eip1559EnvelopeError) throw error;
    fail("serialization-invalid");
  }
}

function createEnvelope(
  input: ExactRecord,
  code: Eip1559EnvelopeFailureCode,
): Eip1559Envelope {
  const chainId = canonicalChain(input.chainId, code);
  const nonce = uint256(input.nonce, code);
  if (nonce > MAX_SAFE_INTEGER_BIGINT) fail(code);
  const to = input.to === null ? null : canonicalAddress(input.to, code);
  const value = uint256(input.value, code);
  const data = canonicalData(input.data, code);
  if (to === null && data === "0x") fail(code);
  const gasLimit = positive(
    input.gasLimit,
    MAX_EIP1559_ENVELOPE_GAS_LIMIT,
    code,
  );
  const maxFeePerGas = positive(
    input.maxFeePerGas,
    MAX_EIP1559_ENVELOPE_FEE_PER_GAS,
    code,
  );
  const maxPriorityFeePerGas = positive(
    input.maxPriorityFeePerGas,
    MAX_EIP1559_ENVELOPE_FEE_PER_GAS,
    code,
  );
  if (maxPriorityFeePerGas > maxFeePerGas) fail(code);
  const maximumFee = gasLimit * maxFeePerGas;
  const maximumCost = maximumFee + value;
  if (maximumFee > MAX_UINT256 || maximumCost > MAX_UINT256) fail(code);
  const unsignedSerialized = serialize({
    chainId,
    nonce,
    to,
    value,
    data,
    gasLimit,
    maxFeePerGas,
    maxPriorityFeePerGas,
  });
  const withoutFingerprint = {
    kind: "eip1559-envelope" as const,
    profile: EIP1559_ENVELOPE_PROFILE,
    chainId,
    nonce,
    to,
    value,
    data,
    gasLimit,
    maxFeePerGas,
    maxPriorityFeePerGas,
    maximumFee,
    maximumCost,
    accessList: Object.freeze([]) as readonly [],
    unsignedSerialized,
  };
  return Object.freeze({
    ...withoutFingerprint,
    fingerprint: envelopeFingerprint(withoutFingerprint),
  });
}

/** Creates the selected type-2-only envelope. It cannot sign or submit. */
export function createEip1559Envelope(candidate: unknown): Eip1559Envelope {
  return createEnvelope(
    exactRecord(
      candidate,
      [
        "chainId",
        "nonce",
        "to",
        "value",
        "data",
        "gasLimit",
        "maxFeePerGas",
        "maxPriorityFeePerGas",
      ],
      "invalid-envelope",
    ),
    "invalid-envelope",
  );
}

/** Rebuilds an untrusted persisted envelope and verifies all derived bytes. */
export function snapshotEip1559Envelope(candidate: unknown): Eip1559Envelope {
  const record = exactRecord(
    candidate,
    [
      "kind",
      "profile",
      "chainId",
      "nonce",
      "to",
      "value",
      "data",
      "gasLimit",
      "maxFeePerGas",
      "maxPriorityFeePerGas",
      "maximumFee",
      "maximumCost",
      "accessList",
      "unsignedSerialized",
      "fingerprint",
    ],
    "invalid-envelope",
  );
  if (
    record.kind !== "eip1559-envelope" ||
    record.profile !== EIP1559_ENVELOPE_PROFILE ||
    !Array.isArray(record.accessList) ||
    record.accessList.length !== 0 ||
    typeof record.unsignedSerialized !== "string" ||
    typeof record.fingerprint !== "string" ||
    !HASH.test(record.fingerprint)
  ) {
    fail("invalid-envelope");
  }
  const reconstructed = createEnvelope(record, "invalid-envelope");
  if (
    record.maximumFee !== reconstructed.maximumFee ||
    record.maximumCost !== reconstructed.maximumCost ||
    record.unsignedSerialized !== reconstructed.unsignedSerialized ||
    record.fingerprint !== reconstructed.fingerprint
  ) {
    fail("invalid-envelope");
  }
  return reconstructed;
}

/** Explicitly changes only fees and regenerates every derived commitment. */
export function editEip1559EnvelopeFees(
  envelopeCandidate: unknown,
  editCandidate: unknown,
): Eip1559Envelope {
  const envelope = snapshotEip1559Envelope(envelopeCandidate);
  const edit = exactRecord(
    editCandidate,
    ["maxFeePerGas", "maxPriorityFeePerGas"],
    "invalid-fee-edit",
  );
  return createEnvelope(
    {
      chainId: envelope.chainId,
      nonce: envelope.nonce,
      to: envelope.to,
      value: envelope.value,
      data: envelope.data,
      gasLimit: envelope.gasLimit,
      maxFeePerGas: edit.maxFeePerGas,
      maxPriorityFeePerGas: edit.maxPriorityFeePerGas,
    },
    "invalid-fee-edit",
  );
}

/** The canonical integer 10% bump, rounded upward even for small fees. */
export function increaseEip1559FeeByTenPercent(value: bigint): bigint {
  const parsed = uint256(value, "invalid-replacement");
  const increased = (parsed * 11n + 9n) / 10n;
  return increased > parsed ? increased : parsed + 1n;
}

function replacementMarket(candidate: unknown): Readonly<{
  maxBaseFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
}> {
  const value = exactRecord(
    candidate,
    ["maxBaseFeePerGas", "maxPriorityFeePerGas"],
    "replacement-fees-unavailable",
  );
  const maxBaseFeePerGas = uint256(
    value.maxBaseFeePerGas,
    "replacement-fees-unavailable",
  );
  const maxPriorityFeePerGas = positive(
    value.maxPriorityFeePerGas,
    MAX_EIP1559_ENVELOPE_FEE_PER_GAS,
    "replacement-fees-unavailable",
  );
  if (
    maxBaseFeePerGas > MAX_EIP1559_ENVELOPE_FEE_PER_GAS ||
    maxBaseFeePerGas + maxPriorityFeePerGas > MAX_EIP1559_ENVELOPE_FEE_PER_GAS
  ) {
    fail("replacement-fees-unavailable");
  }
  return Object.freeze({ maxBaseFeePerGas, maxPriorityFeePerGas });
}

function envelopeFromCandidate(
  candidate: unknown,
  code: Eip1559EnvelopeFailureCode,
): Eip1559Envelope {
  try {
    if (
      candidate &&
      typeof candidate === "object" &&
      !Array.isArray(candidate)
    ) {
      const descriptor = Object.getOwnPropertyDescriptor(candidate, "kind");
      if (
        descriptor?.enumerable &&
        "value" in descriptor &&
        descriptor.value === "eip1559-envelope"
      ) {
        return snapshotEip1559Envelope(candidate);
      }
    }
    return createEip1559Envelope(candidate);
  } catch {
    fail(code);
  }
}

function replacementCandidates(
  original: Eip1559Envelope,
  candidate: unknown,
  code: Eip1559EnvelopeFailureCode = "replacement-unavailable",
): readonly Eip1559Envelope[] {
  const values = exactArray(
    candidate,
    1,
    MAX_REPLACEMENT_COMPETITORS,
    code,
  ).map((entry) => {
    return envelopeFromCandidate(entry, code);
  });
  if (
    values.some(
      (value) =>
        value.chainId !== original.chainId || value.nonce !== original.nonce,
    ) ||
    !values.some((value) => value.fingerprint === original.fingerprint) ||
    new Set(values.map((value) => value.fingerprint)).size !== values.length
  ) {
    fail(code);
  }
  // The candidates form a set. Stable fingerprint order keeps caller
  // iteration order from changing either review or native commitments.
  return Object.freeze(
    [...values].sort((left, right) =>
      left.fingerprint.localeCompare(right.fingerprint),
    ),
  );
}

/**
 * Finds the independent maximum caps for all local live same-nonce type-2
 * candidates and returns the least fee pair that both replaces them and meets
 * the current configured fee-market evidence.
 */
export function deriveEip1559ReplacementFees(
  originalCandidate: unknown,
  candidatesCandidate: unknown,
  marketCandidate: unknown,
): Readonly<Eip1559FeeEditInput> {
  const original = envelopeFromCandidate(
    originalCandidate,
    "replacement-unavailable",
  );
  const candidates = replacementCandidates(original, candidatesCandidate);
  const market = replacementMarket(marketCandidate);
  const maximumPriority = candidates.reduce(
    (maximum, candidate) =>
      candidate.maxPriorityFeePerGas > maximum
        ? candidate.maxPriorityFeePerGas
        : maximum,
    0n,
  );
  const maximumFee = candidates.reduce(
    (maximum, candidate) =>
      candidate.maxFeePerGas > maximum ? candidate.maxFeePerGas : maximum,
    0n,
  );
  const minPriority = increaseEip1559FeeByTenPercent(maximumPriority);
  const minMaximum = increaseEip1559FeeByTenPercent(maximumFee);
  const maxPriorityFeePerGas =
    minPriority > market.maxPriorityFeePerGas
      ? minPriority
      : market.maxPriorityFeePerGas;
  const currentMarketMaximum =
    market.maxBaseFeePerGas + market.maxPriorityFeePerGas;
  const maxFeePerGas = [
    minMaximum,
    currentMarketMaximum,
    maxPriorityFeePerGas,
  ].reduce((maximum, value) => (value > maximum ? value : maximum), 0n);
  if (
    maxPriorityFeePerGas > MAX_EIP1559_ENVELOPE_FEE_PER_GAS ||
    maxFeePerGas > MAX_EIP1559_ENVELOPE_FEE_PER_GAS
  ) {
    fail("replacement-fees-unavailable");
  }
  return Object.freeze({ maxFeePerGas, maxPriorityFeePerGas });
}

/** Ensures a manually edited candidate still replaces every live same-nonce one. */
export function assertEip1559ReplacementFeeFloor(
  candidate: unknown,
  liveCandidatesCandidate: unknown,
): Eip1559Envelope {
  const envelope = envelopeFromCandidate(candidate, "replacement-unavailable");
  const candidates = exactArray(
    liveCandidatesCandidate,
    1,
    MAX_REPLACEMENT_COMPETITORS,
    "replacement-unavailable",
  ).map((entry) => envelopeFromCandidate(entry, "replacement-unavailable"));
  if (
    candidates.some(
      (existing) =>
        existing.chainId !== envelope.chainId ||
        existing.nonce !== envelope.nonce,
    )
  ) {
    fail("replacement-unavailable");
  }
  const maximumPriority = candidates.reduce(
    (maximum, existing) =>
      existing.maxPriorityFeePerGas > maximum
        ? existing.maxPriorityFeePerGas
        : maximum,
    0n,
  );
  const maximumFee = candidates.reduce(
    (maximum, existing) =>
      existing.maxFeePerGas > maximum ? existing.maxFeePerGas : maximum,
    0n,
  );
  if (
    envelope.maxPriorityFeePerGas <
      increaseEip1559FeeByTenPercent(maximumPriority) ||
    envelope.maxFeePerGas < increaseEip1559FeeByTenPercent(maximumFee)
  ) {
    fail("replacement-fees-too-low");
  }
  return envelope;
}

function replacementFingerprint(
  value: Omit<Eip1559ReplacementIntent, "fingerprint">,
): `0x${string}` {
  return fingerprint([
    "wren.eip1559-replacement-intent.v2",
    value.profile,
    value.replacementKind,
    value.semantics,
    value.replacementLifecycle,
    value.originalHash,
    value.signer,
    value.configFingerprint,
    value.observedAtMs.toString(),
    value.expiresAtMs.toString(),
    value.originalFingerprint,
    ...value.candidateFingerprints,
    value.market.maxBaseFeePerGas.toString(),
    value.market.maxPriorityFeePerGas.toString(),
    value.envelope.fingerprint,
    value.additionalFee.kind,
    ...(value.additionalFee.kind === "none"
      ? []
      : [
          value.additionalFee.oracle,
          ...value.additionalFee.candidates.flatMap((candidate) => [
            candidate.unsignedTransaction,
            candidate.l1Fee.toString(),
          ]),
          value.additionalFee.replacement.unsignedTransaction,
          value.additionalFee.replacement.l1Fee.toString(),
        ]),
  ]);
}

function replacementAdditionalFee(
  candidate: unknown,
  chainId: Eip155ChainId,
  candidateFingerprints: readonly `0x${string}`[],
  replacement: Eip1559Envelope,
): Eip1559ReplacementAdditionalFeeEvidence {
  const kind = (() => {
    try {
      if (
        !candidate ||
        typeof candidate !== "object" ||
        Array.isArray(candidate)
      )
        fail("invalid-replacement");
      const descriptor = Object.getOwnPropertyDescriptor(candidate, "kind");
      if (!descriptor?.enumerable || !("value" in descriptor))
        fail("invalid-replacement");
      return descriptor.value;
    } catch {
      fail("invalid-replacement");
    }
  })();
  if (chainId !== "eip155:8453") {
    const none = exactRecord(candidate, ["kind"], "invalid-replacement");
    if (kind !== "none" || none.kind !== "none") fail("invalid-replacement");
    return Object.freeze({ kind: "none" as const });
  }
  const record = exactRecord(
    candidate,
    ["kind", "oracle", "candidates", "replacement"],
    "invalid-replacement",
  );
  if (
    kind !== "op-stack-l1-fee" ||
    record.oracle !== OP_STACK_GAS_PRICE_ORACLE
  ) {
    fail("invalid-replacement");
  }
  const values = exactArray(
    record.candidates,
    candidateFingerprints.length,
    candidateFingerprints.length,
    "invalid-replacement",
  ).map((entry, index) => {
    const value = exactRecord(
      entry,
      ["unsignedTransaction", "l1Fee"],
      "invalid-replacement",
    );
    let candidateEnvelope: Eip1559Envelope;
    try {
      const transaction = Transaction.from(value.unsignedTransaction as string);
      if (
        transaction.type !== 2 ||
        transaction.signature !== null ||
        transaction.accessList?.length !== 0 ||
        transaction.maxFeePerGas === null ||
        transaction.maxPriorityFeePerGas === null ||
        transaction.unsignedSerialized !== value.unsignedTransaction
      ) {
        fail("invalid-replacement");
      }
      candidateEnvelope = createEip1559Envelope({
        chainId,
        nonce: BigInt(transaction.nonce),
        to: transaction.to,
        value: transaction.value,
        data: transaction.data,
        gasLimit: transaction.gasLimit,
        maxFeePerGas: transaction.maxFeePerGas,
        maxPriorityFeePerGas: transaction.maxPriorityFeePerGas,
      });
    } catch {
      fail("invalid-replacement");
    }
    if (candidateEnvelope.fingerprint !== candidateFingerprints[index])
      fail("invalid-replacement");
    return Object.freeze({
      unsignedTransaction: value.unsignedTransaction as `0x02${string}`,
      l1Fee: uint256(value.l1Fee, "invalid-replacement"),
    });
  });
  const replacementValue = exactRecord(
    record.replacement,
    ["unsignedTransaction", "l1Fee"],
    "invalid-replacement",
  );
  if (replacementValue.unsignedTransaction !== replacement.unsignedSerialized)
    fail("invalid-replacement");
  return Object.freeze({
    kind: "op-stack-l1-fee" as const,
    oracle: OP_STACK_GAS_PRICE_ORACLE,
    candidates: Object.freeze(values),
    replacement: Object.freeze({
      unsignedTransaction:
        replacementValue.unsignedTransaction as `0x02${string}`,
      l1Fee: uint256(replacementValue.l1Fee, "invalid-replacement"),
    }),
  });
}

function replacementKind(candidate: unknown): "speed-up" | "cancel" {
  try {
    if (
      !candidate ||
      typeof candidate !== "object" ||
      Array.isArray(candidate)
    ) {
      fail("invalid-replacement");
    }
    const descriptor = Object.getOwnPropertyDescriptor(candidate, "kind");
    if (!descriptor?.enumerable || !("value" in descriptor))
      fail("invalid-replacement");
    if (descriptor.value !== "speed-up" && descriptor.value !== "cancel") {
      fail("invalid-replacement");
    }
    return descriptor.value;
  } catch {
    fail("invalid-replacement");
  }
}

function replacementOriginal(candidate: unknown): Eip1559Envelope {
  return envelopeFromCandidate(candidate, "invalid-replacement");
}

/**
 * Constructs a speed-up or cancellation *attempt* from freshly observed,
 * locally persisted type-2 evidence. It deliberately cannot infer network
 * success from nonce movement and contains no signing or submit capability.
 */
export function createEip1559ReplacementIntent(
  candidate: unknown,
): Eip1559ReplacementIntent {
  const kind = replacementKind(candidate);
  if (kind === "cancel") {
    try {
      const descriptor = Object.getOwnPropertyDescriptor(
        candidate as object,
        "cancellationGasLimit",
      );
      if (!descriptor?.enumerable || !("value" in descriptor)) {
        fail("cancellation-gas-unavailable");
      }
    } catch {
      fail("cancellation-gas-unavailable");
    }
  }
  const record = exactRecord(
    candidate,
    kind === "cancel"
      ? [
          "kind",
          "originalHash",
          "original",
          "signer",
          "configFingerprint",
          "observedAtMs",
          "expiresAtMs",
          "originalReceipt",
          "latestNonce",
          "replacementLifecycle",
          "liveSameNonce",
          "market",
          "cancellationGasLimit",
          "additionalFee",
        ]
      : [
          "kind",
          "originalHash",
          "original",
          "signer",
          "configFingerprint",
          "observedAtMs",
          "expiresAtMs",
          "originalReceipt",
          "latestNonce",
          "replacementLifecycle",
          "liveSameNonce",
          "market",
          "additionalFee",
        ],
    "invalid-replacement",
  );
  if (
    typeof record.originalHash !== "string" ||
    !HASH.test(record.originalHash) ||
    typeof record.configFingerprint !== "string" ||
    !HASH.test(record.configFingerprint) ||
    (record.originalReceipt !== null && record.originalReceipt !== "present") ||
    !Number.isSafeInteger(record.observedAtMs) ||
    !Number.isSafeInteger(record.expiresAtMs) ||
    (record.observedAtMs as number) <= 0 ||
    (record.expiresAtMs as number) <= (record.observedAtMs as number) ||
    (record.expiresAtMs as number) > MAX_DATE_MILLISECONDS ||
    (record.expiresAtMs as number) - (record.observedAtMs as number) >
      MAX_REPLACEMENT_EVIDENCE_TTL_MS
  ) {
    fail("invalid-replacement");
  }
  if (record.originalReceipt === "present") fail("original-receipt-present");
  if (record.replacementLifecycle === "already-pending") {
    fail("replacement-already-pending");
  }
  if (record.replacementLifecycle === "submission-uncertain") {
    fail("replacement-submission-uncertain");
  }
  if (record.replacementLifecycle !== "available") fail("invalid-replacement");
  const original = replacementOriginal(record.original);
  const signer = canonicalAddress(record.signer, "invalid-replacement");
  const latestNonce = uint256(record.latestNonce, "invalid-replacement");
  if (latestNonce > original.nonce) fail("original-nonce-advanced");
  const candidates = replacementCandidates(
    original,
    record.liveSameNonce,
    "replacement-candidates-unavailable",
  );
  const fees = deriveEip1559ReplacementFees(
    original,
    candidates,
    record.market,
  );
  const envelope = createEip1559Envelope({
    chainId: original.chainId,
    nonce: original.nonce,
    to: kind === "speed-up" ? original.to : signer,
    value: kind === "speed-up" ? original.value : 0n,
    data: kind === "speed-up" ? original.data : "0x",
    gasLimit:
      kind === "speed-up"
        ? original.gasLimit
        : positive(
            record.cancellationGasLimit,
            MAX_EIP1559_ENVELOPE_GAS_LIMIT,
            "cancellation-gas-unavailable",
          ),
    ...fees,
  });
  assertEip1559ReplacementFeeFloor(envelope, candidates);
  const additionalFee = replacementAdditionalFee(
    record.additionalFee,
    original.chainId,
    candidates.map((candidate) => candidate.fingerprint),
    envelope,
  );
  const withoutFingerprint = {
    kind: "eip1559-replacement-intent" as const,
    profile: EIP1559_ENVELOPE_PROFILE,
    replacementKind: kind,
    semantics: "attempt-only" as const,
    replacementLifecycle: "available" as const,
    originalHash: record.originalHash as `0x${string}`,
    signer,
    configFingerprint: record.configFingerprint as `0x${string}`,
    observedAtMs: record.observedAtMs as number,
    expiresAtMs: record.expiresAtMs as number,
    original,
    originalFingerprint: original.fingerprint,
    candidateFingerprints: Object.freeze(
      candidates.map((value) => value.fingerprint),
    ),
    market: replacementMarket(record.market),
    envelope,
    additionalFee,
  };
  return Object.freeze({
    ...withoutFingerprint,
    fingerprint: replacementFingerprint(withoutFingerprint),
  });
}

/** Any fresh-evidence drift invalidates the previous replacement review. */
export function assertEip1559ReplacementIntentStable(
  expectedCandidate: unknown,
  actualCandidate: unknown,
): Eip1559ReplacementIntent {
  const expected = snapshotEip1559ReplacementIntent(expectedCandidate);
  const actual = snapshotEip1559ReplacementIntent(actualCandidate);
  if (expected.fingerprint !== actual.fingerprint) {
    fail("replacement-evidence-changed");
  }
  return actual;
}

/** Reconstructs a persisted replacement evidence object without trusting it. */
export function snapshotEip1559ReplacementIntent(
  candidate: unknown,
): Eip1559ReplacementIntent {
  const record = exactRecord(
    candidate,
    [
      "kind",
      "profile",
      "replacementKind",
      "semantics",
      "replacementLifecycle",
      "originalHash",
      "signer",
      "configFingerprint",
      "observedAtMs",
      "expiresAtMs",
      "original",
      "originalFingerprint",
      "candidateFingerprints",
      "market",
      "envelope",
      "additionalFee",
      "fingerprint",
    ],
    "invalid-replacement",
  );
  if (
    record.kind !== "eip1559-replacement-intent" ||
    record.profile !== EIP1559_ENVELOPE_PROFILE ||
    (record.replacementKind !== "speed-up" &&
      record.replacementKind !== "cancel") ||
    record.semantics !== "attempt-only" ||
    record.replacementLifecycle !== "available" ||
    typeof record.originalHash !== "string" ||
    !HASH.test(record.originalHash) ||
    typeof record.configFingerprint !== "string" ||
    !HASH.test(record.configFingerprint) ||
    typeof record.originalFingerprint !== "string" ||
    !HASH.test(record.originalFingerprint) ||
    typeof record.fingerprint !== "string" ||
    !HASH.test(record.fingerprint) ||
    !Number.isSafeInteger(record.observedAtMs) ||
    !Number.isSafeInteger(record.expiresAtMs) ||
    (record.observedAtMs as number) <= 0 ||
    (record.expiresAtMs as number) <= (record.observedAtMs as number) ||
    (record.expiresAtMs as number) > MAX_DATE_MILLISECONDS ||
    (record.expiresAtMs as number) - (record.observedAtMs as number) >
      MAX_REPLACEMENT_EVIDENCE_TTL_MS
  ) {
    fail("invalid-replacement");
  }
  const signer = canonicalAddress(record.signer, "invalid-replacement");
  const original = snapshotEip1559Envelope(record.original);
  const envelope = snapshotEip1559Envelope(record.envelope);
  const market = replacementMarket(record.market);
  const candidateFingerprints = exactArray(
    record.candidateFingerprints,
    1,
    MAX_REPLACEMENT_COMPETITORS,
    "invalid-replacement",
  ).map((entry) => {
    if (typeof entry !== "string" || !HASH.test(entry))
      fail("invalid-replacement");
    return entry as `0x${string}`;
  });
  if (
    new Set(candidateFingerprints).size !== candidateFingerprints.length ||
    !candidateFingerprints.includes(record.originalFingerprint as `0x${string}`)
  ) {
    fail("invalid-replacement");
  }
  const additionalFee = replacementAdditionalFee(
    record.additionalFee,
    original.chainId,
    candidateFingerprints,
    envelope,
  );
  if (
    original.fingerprint !== record.originalFingerprint ||
    envelope.chainId !== original.chainId ||
    envelope.nonce !== original.nonce
  ) {
    fail("invalid-replacement");
  }
  if (
    record.replacementKind === "speed-up" &&
    (envelope.to !== original.to ||
      envelope.value !== original.value ||
      envelope.data !== original.data ||
      envelope.gasLimit !== original.gasLimit)
  ) {
    fail("invalid-replacement");
  }
  if (
    record.replacementKind === "cancel" &&
    (envelope.to !== signer || envelope.value !== 0n || envelope.data !== "0x")
  ) {
    fail("invalid-replacement");
  }
  const withoutFingerprint = {
    kind: "eip1559-replacement-intent" as const,
    profile: EIP1559_ENVELOPE_PROFILE,
    replacementKind: record.replacementKind as "speed-up" | "cancel",
    semantics: "attempt-only" as const,
    replacementLifecycle: "available" as const,
    originalHash: record.originalHash as `0x${string}`,
    signer,
    configFingerprint: record.configFingerprint as `0x${string}`,
    observedAtMs: record.observedAtMs as number,
    expiresAtMs: record.expiresAtMs as number,
    original,
    originalFingerprint: record.originalFingerprint as `0x${string}`,
    candidateFingerprints: Object.freeze(candidateFingerprints),
    market,
    envelope,
    additionalFee,
  };
  const reconstructed = Object.freeze({
    ...withoutFingerprint,
    fingerprint: replacementFingerprint(withoutFingerprint),
  });
  if (record.fingerprint !== reconstructed.fingerprint)
    fail("invalid-replacement");
  return reconstructed;
}
