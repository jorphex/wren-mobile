import { keccak256, toUtf8Bytes } from "ethers";

import {
  createContractCallPreflight,
  prepareContractCallPreflight,
  revalidateContractCallPreflight,
  type ContractCallPreflight,
  type ContractCallPreflightInput,
  type ContractCallSimulationProof,
} from "./contractCallPreflight";

/** This profile is deliberately not a general contract-call profile. */
export const ERC20_TRANSFER_PREFLIGHT_PROFILE =
  "erc20-transfer-type2-v1" as const;
export const ERC20_TRANSFER_SELECTOR = "a9059cbb" as const;
export const MAX_ERC20_TRANSFER_PREFLIGHT_TTL_MS = 60_000;

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const FINGERPRINT = /^0x[0-9a-f]{64}$/;
const MAX_UINT256 = (1n << 256n) - 1n;

export const ERC20_TRANSFER_PREFLIGHT_VALIDATION = Object.freeze({
  InvalidShape: "invalid-shape",
  TokenInvalid: "token-invalid",
  TransferInvalid: "transfer-invalid",
  CalldataInvalid: "calldata-invalid",
  IntentMismatch: "intent-mismatch",
  TokenBalanceInvalid: "token-balance-invalid",
  NativeFeeCoverageInvalid: "native-fee-coverage-invalid",
  ExpiryInvalid: "expiry-invalid",
  RailInvalid: "rail-invalid",
} as const);

export type Erc20TransferPreflightErrorCode =
  (typeof ERC20_TRANSFER_PREFLIGHT_VALIDATION)[keyof typeof ERC20_TRANSFER_PREFLIGHT_VALIDATION];

export class Erc20TransferPreflightError extends Error {
  constructor(readonly code: Erc20TransferPreflightErrorCode) {
    super(code);
    this.name = "Erc20TransferPreflightError";
  }
}

interface Erc20TokenIdentityBase {
  readonly chainId: "eip155:1" | "eip155:11155111" | "eip155:8453";
  readonly contractAddress: string;
  readonly decimals: number;
}

/** Actual local metadata observation; it takes precedence over catalog data. */
export interface CustomErc20TokenIdentity extends Erc20TokenIdentityBase {
  readonly source: "custom";
  readonly evidenceFingerprint: `0x${string}`;
  readonly updatedAtMs: number;
}

/** Bundled reviewed entry. It has catalog provenance, not fabricated RPC evidence. */
export interface ReviewedCatalogErc20TokenIdentity extends Erc20TokenIdentityBase {
  readonly source: "reviewed-catalog";
  readonly catalogRevision: number;
  readonly catalogSource: string;
}

export type PersistedErc20TokenIdentity =
  CustomErc20TokenIdentity | ReviewedCatalogErc20TokenIdentity;

export interface Erc20Transfer {
  readonly recipient: string;
  readonly amount: bigint;
}

export interface Erc20TransferTokenBalance {
  /** Fresh canonical-block ERC-20 balance; cached portfolio values are invalid. */
  readonly anchored: bigint;
  /** Fresh pending ERC-20 balance. */
  readonly pending: bigint;
  /** Deterministic ERC-20 balance after this exact transfer. */
  readonly after: bigint;
}

export interface Erc20TransferPreflightInput {
  readonly token: PersistedErc20TokenIdentity;
  readonly transfer: Erc20Transfer;
  readonly tokenBalance: Erc20TransferTokenBalance;
  /** Safe canonical-block, fee, nonce and simulation rails supplied freshly. */
  readonly rail: ContractCallPreflightInput;
}

export interface Erc20TransferPreflightPreparation {
  readonly phase: "erc20-transfer-simulation-prepared";
  readonly profile: typeof ERC20_TRANSFER_PREFLIGHT_PROFILE;
  readonly confirmable: false;
  readonly token: Readonly<PersistedErc20TokenIdentity>;
  readonly transfer: Readonly<Erc20Transfer>;
  readonly tokenBalance: Readonly<Erc20TransferTokenBalance>;
  readonly rail: ReturnType<typeof prepareContractCallPreflight>;
  readonly fingerprint: `0x${string}`;
}

export interface Erc20TransferPreflight {
  readonly phase: "erc20-transfer-preflight-evidence";
  readonly profile: typeof ERC20_TRANSFER_PREFLIGHT_PROFILE;
  readonly confirmable: false;
  readonly token: Readonly<PersistedErc20TokenIdentity>;
  readonly transfer: Readonly<Erc20Transfer>;
  /** Kept distinct from native ETH held for EIP-1559 fee coverage. */
  readonly tokenBalance: Readonly<Erc20TransferTokenBalance>;
  readonly nativeFeeCoverage: Readonly<{
    anchored: bigint;
    pending: bigint;
    maximumFee: bigint;
    /** Conservative post-fee amount from min(anchored,pending), not pending alone. */
    remainingMinimum: bigint;
  }>;
  /** Pinned canonical-block, fee and simulation evidence; no execution grant. */
  readonly rail: ContractCallPreflight;
  readonly fingerprint: `0x${string}`;
}

type ExactRecord = Record<string, unknown>;

function fail(code: Erc20TransferPreflightErrorCode): never {
  throw new Erc20TransferPreflightError(code);
}

function exactRecord(
  value: unknown,
  keys: readonly string[],
  code: Erc20TransferPreflightErrorCode,
): ExactRecord {
  try {
    if (!value || typeof value !== "object" || Array.isArray(value)) fail(code);
    const ownKeys = Reflect.ownKeys(value);
    const prototype = Object.getPrototypeOf(value);
    if (
      (prototype !== Object.prototype && prototype !== null) ||
      ownKeys.length !== keys.length ||
      ownKeys.some((key) => typeof key !== "string" || !keys.includes(key))
    )
      fail(code);
    const output = Object.create(null) as ExactRecord;
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor?.enumerable || !("value" in descriptor)) fail(code);
      output[key] = descriptor.value;
    }
    return output;
  } catch {
    fail(code);
  }
}

function address(
  value: unknown,
  code: Erc20TransferPreflightErrorCode,
): string {
  if (
    typeof value !== "string" ||
    !ADDRESS.test(value) ||
    /^0x0{40}$/i.test(value)
  )
    fail(code);
  return `0x${value.slice(2).toLowerCase()}`;
}

function uint256(
  value: unknown,
  code: Erc20TransferPreflightErrorCode,
): bigint {
  if (typeof value !== "bigint" || value <= 0n || value > MAX_UINT256)
    fail(code);
  return value;
}

/** Pure canonical ABI encoder. It never decodes aliases, selectors, or trailing data. */
export function encodeErc20TransferCalldata(
  transfer: Erc20Transfer,
): `0x${string}` {
  const record = exactRecord(
    transfer,
    ["recipient", "amount"],
    ERC20_TRANSFER_PREFLIGHT_VALIDATION.TransferInvalid,
  );
  const recipient = address(
    record.recipient,
    ERC20_TRANSFER_PREFLIGHT_VALIDATION.TransferInvalid,
  );
  const amount = uint256(
    record.amount,
    ERC20_TRANSFER_PREFLIGHT_VALIDATION.TransferInvalid,
  );
  return `0x${ERC20_TRANSFER_SELECTOR}${"0".repeat(24)}${recipient.slice(2)}${amount.toString(16).padStart(64, "0")}`;
}

/** Pure strict decoder for exactly transfer(address,uint256), exactly 68 bytes. */
export function decodeErc20TransferCalldata(
  data: unknown,
): Readonly<Erc20Transfer> {
  if (typeof data !== "string" || !/^0xa9059cbb[0-9a-f]{128}$/.test(data))
    fail(ERC20_TRANSFER_PREFLIGHT_VALIDATION.CalldataInvalid);
  const recipientWord = data.slice(10, 74);
  if (!/^0{24}[0-9a-f]{40}$/.test(recipientWord))
    fail(ERC20_TRANSFER_PREFLIGHT_VALIDATION.CalldataInvalid);
  const recipient = address(
    `0x${recipientWord.slice(24)}`,
    ERC20_TRANSFER_PREFLIGHT_VALIDATION.CalldataInvalid,
  );
  const amount = BigInt(`0x${data.slice(74)}`);
  if (amount === 0n) fail(ERC20_TRANSFER_PREFLIGHT_VALIDATION.CalldataInvalid);
  return Object.freeze({ recipient, amount });
}

function token(value: unknown): Readonly<PersistedErc20TokenIdentity> {
  const source =
    value && typeof value === "object"
      ? Object.getOwnPropertyDescriptor(value, "source")?.value
      : undefined;
  const record = exactRecord(
    value,
    source === "custom"
      ? [
          "source",
          "chainId",
          "evidenceFingerprint",
          "updatedAtMs",
          "contractAddress",
          "decimals",
        ]
      : source === "reviewed-catalog"
        ? [
            "source",
            "chainId",
            "catalogRevision",
            "catalogSource",
            "contractAddress",
            "decimals",
          ]
        : [],
    ERC20_TRANSFER_PREFLIGHT_VALIDATION.TokenInvalid,
  );
  if (
    (record.chainId !== "eip155:1" &&
      record.chainId !== "eip155:11155111" &&
      record.chainId !== "eip155:8453") ||
    typeof record.decimals !== "number" ||
    !Number.isInteger(record.decimals) ||
    record.decimals < 0 ||
    record.decimals > 255
  )
    fail(ERC20_TRANSFER_PREFLIGHT_VALIDATION.TokenInvalid);
  const base = {
    chainId: record.chainId,
    contractAddress: address(
      record.contractAddress,
      ERC20_TRANSFER_PREFLIGHT_VALIDATION.TokenInvalid,
    ),
    decimals: record.decimals,
  } as const;
  if (record.source === "custom") {
    if (
      typeof record.evidenceFingerprint !== "string" ||
      !FINGERPRINT.test(record.evidenceFingerprint) ||
      !Number.isSafeInteger(record.updatedAtMs) ||
      (record.updatedAtMs as number) < 0
    )
      fail(ERC20_TRANSFER_PREFLIGHT_VALIDATION.TokenInvalid);
    return Object.freeze({
      ...base,
      source: "custom" as const,
      evidenceFingerprint: record.evidenceFingerprint as `0x${string}`,
      updatedAtMs: record.updatedAtMs as number,
    });
  }
  if (
    !Number.isSafeInteger(record.catalogRevision) ||
    (record.catalogRevision as number) < 1 ||
    typeof record.catalogSource !== "string" ||
    record.catalogSource.length < 1 ||
    record.catalogSource.length > 160
  )
    fail(ERC20_TRANSFER_PREFLIGHT_VALIDATION.TokenInvalid);
  return Object.freeze({
    ...base,
    source: "reviewed-catalog" as const,
    catalogRevision: record.catalogRevision as number,
    catalogSource: record.catalogSource as string,
  });
}

/** Binds all real provenance fields without inventing a metadata observation. */
export function erc20TokenIdentityFingerprint(
  token: PersistedErc20TokenIdentity,
): `0x${string}` {
  return fingerprint(
    token.source === "custom"
      ? [
          "wren.erc20-token.custom.v1",
          token.chainId,
          token.contractAddress,
          token.decimals.toString(),
          token.evidenceFingerprint,
          token.updatedAtMs.toString(),
        ]
      : [
          "wren.erc20-token.reviewed-catalog.v1",
          token.chainId,
          token.contractAddress,
          token.decimals.toString(),
          token.catalogRevision.toString(),
          token.catalogSource,
        ],
  );
}

function balance(
  value: unknown,
  amount: bigint,
): Readonly<Erc20TransferTokenBalance> {
  const record = exactRecord(
    value,
    ["anchored", "pending", "after"],
    ERC20_TRANSFER_PREFLIGHT_VALIDATION.TokenBalanceInvalid,
  );
  for (const key of ["anchored", "pending", "after"] as const)
    if (
      typeof record[key] !== "bigint" ||
      record[key] < 0n ||
      record[key] > MAX_UINT256
    )
      fail(ERC20_TRANSFER_PREFLIGHT_VALIDATION.TokenBalanceInvalid);
  if (
    (record.anchored as bigint) < amount ||
    (record.pending as bigint) < amount ||
    record.after !== (record.pending as bigint) - amount
  )
    fail(ERC20_TRANSFER_PREFLIGHT_VALIDATION.TokenBalanceInvalid);
  return Object.freeze({
    anchored: record.anchored as bigint,
    pending: record.pending as bigint,
    after: record.after as bigint,
  });
}

function fingerprint(parts: readonly string[]): `0x${string}` {
  return keccak256(toUtf8Bytes(parts.join("\u0000"))) as `0x${string}`;
}

function preparationFingerprint(value: {
  token: PersistedErc20TokenIdentity;
  transfer: Erc20Transfer;
  tokenBalance: Erc20TransferTokenBalance;
  rail: ReturnType<typeof prepareContractCallPreflight>;
}): `0x${string}` {
  return fingerprint([
    "wren.erc20-transfer.preflight.v1",
    value.token.chainId,
    erc20TokenIdentityFingerprint(value.token),
    value.token.contractAddress,
    value.token.decimals.toString(),
    value.transfer.recipient,
    value.transfer.amount.toString(),
    value.tokenBalance.anchored.toString(),
    value.tokenBalance.pending.toString(),
    value.tokenBalance.after.toString(),
    value.rail.fingerprint,
  ]);
}

function evidenceFingerprint(value: {
  token: PersistedErc20TokenIdentity;
  transfer: Erc20Transfer;
  tokenBalance: Erc20TransferTokenBalance;
  rail: ContractCallPreflight;
}): `0x${string}` {
  return fingerprint([
    "wren.erc20-transfer.evidence.v1",
    value.token.chainId,
    erc20TokenIdentityFingerprint(value.token),
    value.token.contractAddress,
    value.token.decimals.toString(),
    value.transfer.recipient,
    value.transfer.amount.toString(),
    value.tokenBalance.anchored.toString(),
    value.tokenBalance.pending.toString(),
    value.tokenBalance.after.toString(),
    value.rail.fingerprint,
  ]);
}

function canonicalInput(input: unknown) {
  const root = exactRecord(
    input,
    ["token", "transfer", "tokenBalance", "rail"],
    ERC20_TRANSFER_PREFLIGHT_VALIDATION.InvalidShape,
  );
  const selectedToken = token(root.token);
  const canonicalTransfer = decodeErc20TransferCalldata(
    encodeErc20TransferCalldata(root.transfer as Erc20Transfer),
  );
  const canonicalBalance = balance(root.tokenBalance, canonicalTransfer.amount);
  let prepared: ReturnType<typeof prepareContractCallPreflight>;
  try {
    prepared = prepareContractCallPreflight(root.rail);
  } catch {
    fail(ERC20_TRANSFER_PREFLIGHT_VALIDATION.RailInvalid);
  }
  const data = encodeErc20TransferCalldata(canonicalTransfer);
  if (
    prepared.source.chain.id !== selectedToken.chainId ||
    prepared.source.call.to.toLowerCase() !== selectedToken.contractAddress ||
    prepared.source.call.value !== 0n ||
    prepared.source.call.data !== data ||
    prepared.source.intent.call.to !== prepared.source.call.to ||
    prepared.source.intent.call.value !== 0n ||
    prepared.source.intent.call.data !== data ||
    prepared.source.expiresAtMs - prepared.source.observedAtMs >
      MAX_ERC20_TRANSFER_PREFLIGHT_TTL_MS
  )
    fail(ERC20_TRANSFER_PREFLIGHT_VALIDATION.IntentMismatch);
  return Object.freeze({
    token: selectedToken,
    transfer: canonicalTransfer,
    tokenBalance: canonicalBalance,
    rail: prepared,
  });
}

export function prepareErc20TransferPreflight(
  input: unknown,
): Erc20TransferPreflightPreparation {
  const value = canonicalInput(input);
  return Object.freeze({
    phase: "erc20-transfer-simulation-prepared" as const,
    profile: ERC20_TRANSFER_PREFLIGHT_PROFILE,
    confirmable: false as const,
    ...value,
    fingerprint: preparationFingerprint(value),
  });
}

export function createErc20TransferPreflight(
  input: unknown,
): Erc20TransferPreflight {
  const root = exactRecord(
    input,
    ["prepared", "simulation", "evaluatedAtMs"],
    ERC20_TRANSFER_PREFLIGHT_VALIDATION.InvalidShape,
  );
  const preparedRoot = exactRecord(
    root.prepared,
    [
      "phase",
      "profile",
      "confirmable",
      "token",
      "transfer",
      "tokenBalance",
      "rail",
      "fingerprint",
    ],
    ERC20_TRANSFER_PREFLIGHT_VALIDATION.InvalidShape,
  );
  if (
    preparedRoot.phase !== "erc20-transfer-simulation-prepared" ||
    preparedRoot.profile !== ERC20_TRANSFER_PREFLIGHT_PROFILE ||
    preparedRoot.confirmable !== false
  )
    fail(ERC20_TRANSFER_PREFLIGHT_VALIDATION.InvalidShape);
  const value = canonicalInput({
    token: preparedRoot.token,
    transfer: preparedRoot.transfer,
    tokenBalance: preparedRoot.tokenBalance,
    rail: (preparedRoot.rail as { source: unknown }).source,
  });
  const expectedPrepared = prepareErc20TransferPreflight({
    token: value.token,
    transfer: value.transfer,
    tokenBalance: value.tokenBalance,
    rail: value.rail.source,
  });
  if (preparedRoot.fingerprint !== expectedPrepared.fingerprint)
    fail(ERC20_TRANSFER_PREFLIGHT_VALIDATION.InvalidShape);
  let rail: ContractCallPreflight;
  try {
    rail = createContractCallPreflight({
      prepared: value.rail,
      simulation: root.simulation as ContractCallSimulationProof,
      evaluatedAtMs: root.evaluatedAtMs,
    });
  } catch {
    fail(ERC20_TRANSFER_PREFLIGHT_VALIDATION.RailInvalid);
  }
  const nativeFeeCoverage = Object.freeze({
    anchored: rail.evidence.balances.anchored,
    pending: rail.evidence.balances.pending,
    maximumFee: rail.maximumCost,
    remainingMinimum: rail.remainingBalance,
  });
  return Object.freeze({
    phase: "erc20-transfer-preflight-evidence" as const,
    profile: ERC20_TRANSFER_PREFLIGHT_PROFILE,
    confirmable: false as const,
    token: value.token,
    transfer: value.transfer,
    tokenBalance: value.tokenBalance,
    nativeFeeCoverage,
    rail,
    fingerprint: evidenceFingerprint({ ...value, rail }),
  });
}

/** Structural, exact snapshot validation only; fresh execution must rebuild preflight. */
export function validateErc20TransferPreflight(
  input: unknown,
): Erc20TransferPreflight {
  const root = exactRecord(
    input,
    [
      "phase",
      "profile",
      "confirmable",
      "token",
      "transfer",
      "tokenBalance",
      "nativeFeeCoverage",
      "rail",
      "fingerprint",
    ],
    ERC20_TRANSFER_PREFLIGHT_VALIDATION.InvalidShape,
  );
  if (
    root.phase !== "erc20-transfer-preflight-evidence" ||
    root.profile !== ERC20_TRANSFER_PREFLIGHT_PROFILE ||
    root.confirmable !== false
  )
    fail(ERC20_TRANSFER_PREFLIGHT_VALIDATION.InvalidShape);
  let rail: ContractCallPreflight;
  try {
    rail = revalidateContractCallPreflight(root.rail);
  } catch {
    fail(ERC20_TRANSFER_PREFLIGHT_VALIDATION.RailInvalid);
  }
  const selectedToken = token(root.token);
  const canonicalTransfer = decodeErc20TransferCalldata(
    encodeErc20TransferCalldata(root.transfer as Erc20Transfer),
  );
  const canonicalBalance = balance(root.tokenBalance, canonicalTransfer.amount);
  const data = encodeErc20TransferCalldata(canonicalTransfer);
  if (
    rail.chain.id !== selectedToken.chainId ||
    rail.call.to.toLowerCase() !== selectedToken.contractAddress ||
    rail.call.value !== 0n ||
    rail.call.data !== data ||
    rail.intent.call.to !== rail.call.to ||
    rail.intent.call.value !== 0n ||
    rail.intent.call.data !== data ||
    rail.evidence.expiresAtMs - rail.evidence.observedAtMs >
      MAX_ERC20_TRANSFER_PREFLIGHT_TTL_MS
  )
    fail(ERC20_TRANSFER_PREFLIGHT_VALIDATION.IntentMismatch);
  const coverage = exactRecord(
    root.nativeFeeCoverage,
    ["anchored", "pending", "maximumFee", "remainingMinimum"],
    ERC20_TRANSFER_PREFLIGHT_VALIDATION.NativeFeeCoverageInvalid,
  );
  if (
    coverage.anchored !== rail.evidence.balances.anchored ||
    coverage.pending !== rail.evidence.balances.pending ||
    coverage.maximumFee !== rail.maximumCost ||
    coverage.remainingMinimum !== rail.remainingBalance
  )
    fail(ERC20_TRANSFER_PREFLIGHT_VALIDATION.NativeFeeCoverageInvalid);
  const rebuilt = Object.freeze({
    phase: "erc20-transfer-preflight-evidence" as const,
    profile: ERC20_TRANSFER_PREFLIGHT_PROFILE,
    confirmable: false as const,
    token: selectedToken,
    transfer: canonicalTransfer,
    tokenBalance: canonicalBalance,
    nativeFeeCoverage: Object.freeze({
      anchored: rail.evidence.balances.anchored,
      pending: rail.evidence.balances.pending,
      maximumFee: rail.maximumCost,
      remainingMinimum: rail.remainingBalance,
    }),
    rail,
    fingerprint: evidenceFingerprint({
      token: selectedToken,
      transfer: canonicalTransfer,
      tokenBalance: canonicalBalance,
      rail,
    }),
  });
  if (root.fingerprint !== rebuilt.fingerprint)
    fail(ERC20_TRANSFER_PREFLIGHT_VALIDATION.InvalidShape);
  return rebuilt;
}

/**
 * Binds fresh token observations to an already-complete, independently
 * revalidated contract rail. This avoids reconstructing a fake preparation
 * object or accepting a completed rail where raw authority input is required.
 */
export function createErc20TransferPreflightFromCompletedRail(
  input: unknown,
): Erc20TransferPreflight {
  const root = exactRecord(
    input,
    ["token", "transfer", "tokenBalance", "rail"],
    ERC20_TRANSFER_PREFLIGHT_VALIDATION.InvalidShape,
  );
  const selectedToken = token(root.token);
  const canonicalTransfer = decodeErc20TransferCalldata(
    encodeErc20TransferCalldata(root.transfer as Erc20Transfer),
  );
  const canonicalBalance = balance(root.tokenBalance, canonicalTransfer.amount);
  let rail: ContractCallPreflight;
  try {
    rail = revalidateContractCallPreflight(root.rail);
  } catch {
    fail(ERC20_TRANSFER_PREFLIGHT_VALIDATION.RailInvalid);
  }
  const data = encodeErc20TransferCalldata(canonicalTransfer);
  if (
    rail.chain.id !== selectedToken.chainId ||
    rail.call.to.toLowerCase() !== selectedToken.contractAddress ||
    rail.call.value !== 0n ||
    rail.call.data !== data ||
    rail.intent.call.to !== rail.call.to ||
    rail.intent.call.value !== 0n ||
    rail.intent.call.data !== data ||
    rail.evidence.expiresAtMs - rail.evidence.observedAtMs >
      MAX_ERC20_TRANSFER_PREFLIGHT_TTL_MS
  )
    fail(ERC20_TRANSFER_PREFLIGHT_VALIDATION.IntentMismatch);
  const nativeFeeCoverage = Object.freeze({
    anchored: rail.evidence.balances.anchored,
    pending: rail.evidence.balances.pending,
    maximumFee: rail.maximumCost,
    remainingMinimum: rail.remainingBalance,
  });
  return Object.freeze({
    phase: "erc20-transfer-preflight-evidence" as const,
    profile: ERC20_TRANSFER_PREFLIGHT_PROFILE,
    confirmable: false as const,
    token: selectedToken,
    transfer: canonicalTransfer,
    tokenBalance: canonicalBalance,
    nativeFeeCoverage,
    rail,
    fingerprint: evidenceFingerprint({
      token: selectedToken,
      transfer: canonicalTransfer,
      tokenBalance: canonicalBalance,
      rail,
    }),
  });
}
