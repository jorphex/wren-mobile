import { getAddress, keccak256, toUtf8Bytes } from "ethers";

import { canonicalizeEip155ChainId, type Eip155ChainId } from "./chain";

export const SWEEP_SCHEMA_VERSION = 1 as const;
/** Native WalletCall review and receipt persistence currently support four calls. */
export const MAX_SWEEP_CALLS = 4;
export const MAX_SWEEP_TOKEN_DATA_BYTES = 68;
export const MAX_SWEEP_EVIDENCE_TTL_MS = 60_000;
export const SWEEP_EXECUTION = "sequential-non-atomic" as const;

export function isSweepSupportedChain(chainId: Eip155ChainId): boolean {
  return chainId === "eip155:1" || chainId === "eip155:11155111";
}

const MAX_UINT256 = (1n << 256n) - 1n;
const MAX_SAFE_CHAIN_ID = BigInt(Number.MAX_SAFE_INTEGER);
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const OPERATION_ID = /^txop:[0-9a-f]{32}$/;
const FINGERPRINT = /^0x[0-9a-f]{64}$/;
const HEX_DATA = /^0x(?:[0-9a-f]{2})*$/;
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
const TRANSFER_SELECTOR = "a9059cbb";

export type SweepFailureCode =
  | "invalid-selection"
  | "invalid-evidence"
  | "unaffordable"
  | "expired"
  | "changed"
  | "invalid-progress";

export class SweepError extends Error {
  constructor(readonly code: SweepFailureCode) {
    super(code);
    this.name = "SweepError";
  }
}

export interface SweepSelectionInput {
  readonly account: string;
  readonly chainId: string;
  readonly recipient: string;
  readonly tokens: readonly string[];
  readonly includeNative: boolean;
}

export interface SweepSelection {
  readonly kind: "sweep-selection";
  readonly schemaVersion: typeof SWEEP_SCHEMA_VERSION;
  readonly account: string;
  readonly chainId: Eip155ChainId;
  readonly recipient: string;
  readonly tokens: readonly string[];
  readonly includeNative: boolean;
}

export interface SweepFeeInput {
  /** Maximum EVM execution fee for this one sequential transaction. */
  readonly executionMaximumFee: bigint;
  /** Configured-RPC additional data fee, zero when the selected chain has none. */
  readonly l1Fee: bigint;
}

export interface SweepEvidenceInput {
  readonly selection: SweepSelectionInput | SweepSelection;
  readonly tokenBalances: readonly bigint[];
  readonly nativeBalance: bigint;
  /** One bounded maximum-fee proof per ordered call. */
  readonly fees: readonly SweepFeeInput[];
  readonly observedAtMs: number;
  readonly expiresAtMs: number;
}

export interface SweepCall {
  readonly index: number;
  readonly kind: "erc20-transfer" | "native-transfer";
  readonly to: string;
  readonly data: `0x${string}`;
  readonly value: bigint;
}

export interface SweepEvidence {
  readonly kind: "sweep-evidence";
  readonly schemaVersion: typeof SWEEP_SCHEMA_VERSION;
  readonly account: string;
  readonly chainId: Eip155ChainId;
  readonly recipient: string;
  readonly tokens: readonly Readonly<{
    readonly address: string;
    readonly balance: bigint;
  }>[];
  readonly native: Readonly<{
    readonly selected: boolean;
    readonly balance: bigint;
    readonly value: bigint;
  }>;
  readonly fees: readonly Readonly<{
    readonly executionMaximumFee: bigint;
    readonly l1Fee: bigint;
    readonly maximumFee: bigint;
  }>[];
  readonly maximumFee: bigint;
  readonly observedAtMs: number;
  readonly expiresAtMs: number;
  readonly calls: readonly SweepCall[];
  /** This is a review fact, never an atomicity claim. */
  readonly execution: typeof SWEEP_EXECUTION;
  readonly fingerprint: `0x${string}`;
}

export type SweepOutboxState =
  | "reviewing"
  | "interrupted"
  | "signed"
  | "submitting"
  | "submission-uncertain"
  | "submitted";

/** Exact-hash configured-RPC receipt interpretation; nonce movement is never evidence. */
export type SweepReceiptState = "not-observed" | "succeeded" | "reverted";

export interface SweepConfirmedCall {
  readonly index: number;
  readonly operationId: `txop:${string}`;
  readonly transactionHash: `0x${string}`;
}

/** Immutable persistence association expected for every call that was started. */
export interface SweepCallOutboxAssociation {
  readonly index: number;
  readonly operationId: `txop:${string}`;
  readonly state: SweepOutboxState;
  /** Null only before immutable signed bytes exist. */
  readonly transactionHash: `0x${string}` | null;
  readonly receipt: SweepReceiptState;
}

export type SweepRecovery =
  | Readonly<{
      readonly status: "completed";
      readonly confirmedCount: number;
      readonly confirmedPrefix: readonly SweepConfirmedCall[];
      readonly nextIndex: null;
      readonly automaticallyContinue: false;
    }>
  | Readonly<{
      readonly status: "await-explicit-exact-submission";
      readonly confirmedCount: number;
      readonly confirmedPrefix: readonly SweepConfirmedCall[];
      readonly nextIndex: number;
      readonly operationId: `txop:${string}`;
      readonly transactionHash: `0x${string}`;
      readonly automaticallyContinue: false;
    }>
  | Readonly<{
      readonly status: "receipt-reconciliation-required";
      readonly confirmedCount: number;
      readonly confirmedPrefix: readonly SweepConfirmedCall[];
      readonly nextIndex: number;
      readonly operationId: `txop:${string}`;
      readonly transactionHash: `0x${string}`;
      readonly automaticallyContinue: false;
    }>
  | Readonly<{
      readonly status: "confirmed-reverted";
      readonly confirmedCount: number;
      readonly confirmedPrefix: readonly SweepConfirmedCall[];
      readonly nextIndex: number;
      readonly operationId: `txop:${string}`;
      readonly transactionHash: `0x${string}`;
      readonly automaticallyContinue: false;
    }>
  | Readonly<{
      readonly status: "stopped-requires-fresh-review";
      readonly confirmedCount: number;
      readonly confirmedPrefix: readonly SweepConfirmedCall[];
      readonly nextIndex: number;
      readonly automaticallyContinue: false;
    }>;

type ExactRecord = Record<string, unknown>;

function fail(code: SweepFailureCode): never {
  throw new SweepError(code);
}

function exactRecord(
  candidate: unknown,
  keys: readonly string[],
  code: SweepFailureCode,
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
  code: SweepFailureCode,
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

function address(value: unknown, code: SweepFailureCode): string {
  if (typeof value !== "string" || !ADDRESS.test(value)) fail(code);
  try {
    const canonical = getAddress(value);
    if (canonical === ZERO_ADDRESS) fail(code);
    return canonical;
  } catch {
    fail(code);
  }
}

function chainId(value: unknown, code: SweepFailureCode): Eip155ChainId {
  try {
    const chainId = canonicalizeEip155ChainId(value);
    if (BigInt(chainId.slice("eip155:".length)) > MAX_SAFE_CHAIN_ID) {
      fail(code);
    }
    return chainId;
  } catch {
    fail(code);
  }
}

function uint256(value: unknown, code: SweepFailureCode): bigint {
  if (typeof value !== "bigint" || value < 0n || value > MAX_UINT256)
    fail(code);
  return value;
}

function positiveUint256(value: unknown, code: SweepFailureCode): bigint {
  const parsed = uint256(value, code);
  if (parsed === 0n) fail(code);
  return parsed;
}

function evidenceTimes(
  observedCandidate: unknown,
  expiresCandidate: unknown,
  code: SweepFailureCode,
): Readonly<{ observedAtMs: number; expiresAtMs: number }> {
  if (
    !Number.isSafeInteger(observedCandidate) ||
    !Number.isSafeInteger(expiresCandidate) ||
    (observedCandidate as number) <= 0 ||
    (expiresCandidate as number) <= (observedCandidate as number) ||
    (expiresCandidate as number) - (observedCandidate as number) >
      MAX_SWEEP_EVIDENCE_TTL_MS
  ) {
    fail(code);
  }
  return Object.freeze({
    observedAtMs: observedCandidate as number,
    expiresAtMs: expiresCandidate as number,
  });
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>)) {
      deepFreeze(child);
    }
  }
  return value;
}

function fingerprint(parts: readonly string[]): `0x${string}` {
  return keccak256(toUtf8Bytes(parts.join("\u0000"))) as `0x${string}`;
}

function transferData(recipient: string, balance: bigint): `0x${string}` {
  const addressWord = recipient.slice(2).toLowerCase().padStart(64, "0");
  const amountWord = balance.toString(16).padStart(64, "0");
  return `0x${TRANSFER_SELECTOR}${addressWord}${amountWord}` as `0x${string}`;
}

function maximumFee(
  fee: SweepFeeInput,
  code: SweepFailureCode,
): Readonly<{
  executionMaximumFee: bigint;
  l1Fee: bigint;
  maximumFee: bigint;
}> {
  const record = exactRecord(fee, ["executionMaximumFee", "l1Fee"], code);
  const executionMaximumFee = positiveUint256(record.executionMaximumFee, code);
  const l1Fee = uint256(record.l1Fee, code);
  const total = executionMaximumFee + l1Fee;
  if (total > MAX_UINT256) fail(code);
  return Object.freeze({ executionMaximumFee, l1Fee, maximumFee: total });
}

function selectionFingerprint(selection: SweepSelection): `0x${string}` {
  return fingerprint([
    "wren.sweep.selection.v1",
    selection.account,
    selection.chainId,
    selection.recipient,
    selection.includeNative ? "1" : "0",
    ...selection.tokens,
  ]);
}

function evidenceFingerprint(
  value: Omit<SweepEvidence, "fingerprint">,
): `0x${string}` {
  return fingerprint([
    "wren.sweep.evidence.v1",
    selectionFingerprint({
      kind: "sweep-selection",
      schemaVersion: SWEEP_SCHEMA_VERSION,
      account: value.account,
      chainId: value.chainId,
      recipient: value.recipient,
      tokens: value.tokens.map((token) => token.address),
      includeNative: value.native.selected,
    }),
    ...value.tokens.flatMap((token) => [
      token.address,
      token.balance.toString(),
    ]),
    value.native.balance.toString(),
    value.native.value.toString(),
    ...value.fees.flatMap((fee) => [
      fee.executionMaximumFee.toString(),
      fee.l1Fee.toString(),
      fee.maximumFee.toString(),
    ]),
    value.maximumFee.toString(),
    value.observedAtMs.toString(),
    value.expiresAtMs.toString(),
    ...value.calls.flatMap((call) => [
      call.index.toString(),
      call.kind,
      call.to,
      call.data,
      call.value.toString(),
    ]),
    value.execution,
  ]);
}

function callsEqual(
  left: readonly unknown[],
  right: readonly SweepCall[],
): boolean {
  if (left.length !== right.length) return false;
  return left.every((candidate, index) => {
    const expected = right[index];
    if (!expected) return false;
    try {
      const value = exactRecord(
        candidate,
        ["index", "kind", "to", "data", "value"],
        "invalid-evidence",
      );
      return (
        value.index === expected.index &&
        value.kind === expected.kind &&
        value.to === expected.to &&
        value.data === expected.data &&
        value.value === expected.value
      );
    } catch {
      return false;
    }
  });
}

/** Captures a bounded user selection; it has neither signing nor RPC authority. */
export function snapshotSweepSelection(candidate: unknown): SweepSelection {
  const record = exactRecord(
    candidate,
    ["account", "chainId", "recipient", "tokens", "includeNative"],
    "invalid-selection",
  );
  if (typeof record.includeNative !== "boolean") fail("invalid-selection");
  const account = address(record.account, "invalid-selection");
  const recipient = address(record.recipient, "invalid-selection");
  if (account === recipient) fail("invalid-selection");
  const tokensInput = exactArray(
    record.tokens,
    0,
    MAX_SWEEP_CALLS,
    "invalid-selection",
  );
  const tokens = tokensInput.map((token) =>
    address(token, "invalid-selection"),
  );
  if (
    new Set(tokens.map((token) => token.toLowerCase())).size !==
      tokens.length ||
    tokens.some((token) => token === account)
  ) {
    fail("invalid-selection");
  }
  const callCount = tokens.length + (record.includeNative ? 1 : 0);
  if (callCount < 1 || callCount > MAX_SWEEP_CALLS) fail("invalid-selection");

  return deepFreeze({
    kind: "sweep-selection" as const,
    schemaVersion: SWEEP_SCHEMA_VERSION,
    account,
    chainId: chainId(record.chainId, "invalid-selection"),
    recipient,
    tokens: [...tokens],
    includeNative: record.includeNative,
  });
}

function selectionForEvidence(candidate: unknown): SweepSelection {
  try {
    return snapshotSweepSelection(candidate);
  } catch {
    // Callers may carry a previously canonicalized selection into quote
    // assembly. Rebuild it rather than trusting its stored discriminator.
    const record = exactRecord(
      candidate,
      [
        "kind",
        "schemaVersion",
        "account",
        "chainId",
        "recipient",
        "tokens",
        "includeNative",
      ],
      "invalid-evidence",
    );
    if (
      record.kind !== "sweep-selection" ||
      record.schemaVersion !== SWEEP_SCHEMA_VERSION
    ) {
      fail("invalid-evidence");
    }
    try {
      return snapshotSweepSelection({
        account: record.account,
        chainId: record.chainId,
        recipient: record.recipient,
        tokens: record.tokens,
        includeNative: record.includeNative,
      });
    } catch {
      fail("invalid-evidence");
    }
  }
}

/** Builds canonical ERC-20 transfer calldata for one positive exact balance. */
export function buildSweepTokenTransfer(
  tokenCandidate: unknown,
  recipientCandidate: unknown,
  balanceCandidate: unknown,
): SweepCall {
  const to = address(tokenCandidate, "invalid-evidence");
  const recipient = address(recipientCandidate, "invalid-evidence");
  const balance = positiveUint256(balanceCandidate, "invalid-evidence");
  const data = transferData(recipient, balance);
  if (
    !HEX_DATA.test(data) ||
    (data.length - 2) / 2 !== MAX_SWEEP_TOKEN_DATA_BYTES
  ) {
    fail("invalid-evidence");
  }
  return Object.freeze({
    index: 0,
    kind: "erc20-transfer",
    to,
    data,
    value: 0n,
  });
}

/**
 * Commits token-first/native-last calls and aggregate maximum funding. It is
 * deliberately only evidence: application code must obtain it from configured
 * RPC reads and recheck it before every independent native review.
 */
export function createSweepEvidence(candidate: unknown): SweepEvidence {
  const record = exactRecord(
    candidate,
    [
      "selection",
      "tokenBalances",
      "nativeBalance",
      "fees",
      "observedAtMs",
      "expiresAtMs",
    ],
    "invalid-evidence",
  );
  const selection = selectionForEvidence(record.selection);
  const times = evidenceTimes(
    record.observedAtMs,
    record.expiresAtMs,
    "invalid-evidence",
  );
  const tokenBalances = exactArray(
    record.tokenBalances,
    selection.tokens.length,
    selection.tokens.length,
    "invalid-evidence",
  ).map((balance) => positiveUint256(balance, "invalid-evidence"));
  const nativeBalance = uint256(record.nativeBalance, "invalid-evidence");
  const fees = exactArray(
    record.fees,
    selection.tokens.length + (selection.includeNative ? 1 : 0),
    selection.tokens.length + (selection.includeNative ? 1 : 0),
    "invalid-evidence",
  ).map((fee) => maximumFee(fee as SweepFeeInput, "invalid-evidence"));

  let totalMaximumFee = 0n;
  for (const fee of fees) {
    totalMaximumFee += fee.maximumFee;
    if (totalMaximumFee > MAX_UINT256) fail("invalid-evidence");
  }
  if (totalMaximumFee > nativeBalance) fail("unaffordable");
  const nativeValue = selection.includeNative
    ? nativeBalance - totalMaximumFee
    : 0n;
  if (selection.includeNative && nativeValue === 0n) fail("unaffordable");

  const tokens = selection.tokens.map((token, index) =>
    Object.freeze({ address: token, balance: tokenBalances[index]! }),
  );
  const calls: SweepCall[] = tokens.map((token, index) => {
    const transfer = buildSweepTokenTransfer(
      token.address,
      selection.recipient,
      token.balance,
    );
    return Object.freeze({ ...transfer, index });
  });
  if (selection.includeNative) {
    calls.push(
      Object.freeze({
        index: calls.length,
        kind: "native-transfer" as const,
        to: selection.recipient,
        data: "0x" as const,
        value: nativeValue,
      }),
    );
  }

  const withoutFingerprint = {
    kind: "sweep-evidence" as const,
    schemaVersion: SWEEP_SCHEMA_VERSION,
    account: selection.account,
    chainId: selection.chainId,
    recipient: selection.recipient,
    tokens,
    native: Object.freeze({
      selected: selection.includeNative,
      balance: nativeBalance,
      value: nativeValue,
    }),
    fees,
    maximumFee: totalMaximumFee,
    ...times,
    calls,
    execution: SWEEP_EXECUTION,
  };
  return deepFreeze({
    ...withoutFingerprint,
    fingerprint: evidenceFingerprint(withoutFingerprint),
  });
}

/** Reconstructs and verifies a persisted evidence snapshot without trusting it. */
export function snapshotSweepEvidence(candidate: unknown): SweepEvidence {
  const record = exactRecord(
    candidate,
    [
      "kind",
      "schemaVersion",
      "account",
      "chainId",
      "recipient",
      "tokens",
      "native",
      "fees",
      "maximumFee",
      "observedAtMs",
      "expiresAtMs",
      "calls",
      "execution",
      "fingerprint",
    ],
    "invalid-evidence",
  );
  if (
    record.kind !== "sweep-evidence" ||
    record.schemaVersion !== SWEEP_SCHEMA_VERSION ||
    record.execution !== SWEEP_EXECUTION ||
    typeof record.fingerprint !== "string" ||
    !FINGERPRINT.test(record.fingerprint)
  ) {
    fail("invalid-evidence");
  }
  const native = exactRecord(
    record.native,
    ["selected", "balance", "value"],
    "invalid-evidence",
  );
  const times = evidenceTimes(
    record.observedAtMs,
    record.expiresAtMs,
    "invalid-evidence",
  );
  if (typeof native.selected !== "boolean") fail("invalid-evidence");
  const tokens = exactArray(
    record.tokens,
    0,
    MAX_SWEEP_CALLS,
    "invalid-evidence",
  );
  const tokenAddresses: string[] = [];
  const tokenBalances: bigint[] = [];
  for (const token of tokens) {
    const parsed = exactRecord(
      token,
      ["address", "balance"],
      "invalid-evidence",
    );
    tokenAddresses.push(address(parsed.address, "invalid-evidence"));
    tokenBalances.push(positiveUint256(parsed.balance, "invalid-evidence"));
  }
  const fees = exactArray(record.fees, 1, MAX_SWEEP_CALLS, "invalid-evidence");
  const reconstructed = createSweepEvidence({
    selection: {
      account: record.account,
      chainId: record.chainId,
      recipient: record.recipient,
      tokens: tokenAddresses,
      includeNative: native.selected,
    },
    tokenBalances,
    nativeBalance: native.balance,
    ...times,
    fees: fees.map((fee) => {
      const parsed = exactRecord(
        fee,
        ["executionMaximumFee", "l1Fee", "maximumFee"],
        "invalid-evidence",
      );
      const executionMaximumFee = uint256(
        parsed.executionMaximumFee,
        "invalid-evidence",
      );
      const l1Fee = uint256(parsed.l1Fee, "invalid-evidence");
      if (
        uint256(parsed.maximumFee, "invalid-evidence") !==
        executionMaximumFee + l1Fee
      ) {
        fail("invalid-evidence");
      }
      return { executionMaximumFee, l1Fee };
    }),
  });
  if (
    native.value !== reconstructed.native.value ||
    uint256(record.maximumFee, "invalid-evidence") !==
      reconstructed.maximumFee ||
    record.observedAtMs !== reconstructed.observedAtMs ||
    record.expiresAtMs !== reconstructed.expiresAtMs ||
    !callsEqual(
      exactArray(record.calls, 1, MAX_SWEEP_CALLS, "invalid-evidence"),
      reconstructed.calls,
    ) ||
    record.fingerprint !== reconstructed.fingerprint
  ) {
    fail("invalid-evidence");
  }
  return reconstructed;
}

/** Fresh review evidence expires before it can become native signing input. */
export function assertSweepEvidenceLive(
  candidate: unknown,
  nowMs: unknown,
): SweepEvidence {
  const evidence = snapshotSweepEvidence(candidate);
  if (
    !Number.isSafeInteger(nowMs) ||
    (nowMs as number) <= 0 ||
    (nowMs as number) >= evidence.expiresAtMs
  ) {
    fail("expired");
  }
  return evidence;
}

/** Any quoted change invalidates review; callers must make a fresh quote. */
export function assertSweepEvidenceStable(
  expected: unknown,
  actual: unknown,
): SweepEvidence {
  const expectedSnapshot = snapshotSweepEvidence(expected);
  const actualSnapshot = snapshotSweepEvidence(actual);
  if (expectedSnapshot.fingerprint !== actualSnapshot.fingerprint)
    fail("changed");
  return actualSnapshot;
}

/**
 * Interprets persisted per-call outbox and receipt state without authorizing a
 * retry. RPC submission is not completion: only an exact configured-RPC
 * receipt can advance a confirmed prefix. A missing suffix is intentional.
 */
export function deriveSweepRecovery(
  evidenceCandidate: unknown,
  associationsCandidate: unknown,
): SweepRecovery {
  const evidence = snapshotSweepEvidence(evidenceCandidate);
  const associations = exactArray(
    associationsCandidate,
    0,
    evidence.calls.length,
    "invalid-progress",
  );
  const states = new Set<SweepOutboxState>([
    "reviewing",
    "interrupted",
    "signed",
    "submitting",
    "submission-uncertain",
    "submitted",
  ]);
  const receipts = new Set<SweepReceiptState>([
    "not-observed",
    "succeeded",
    "reverted",
  ]);
  const signedStates = new Set<SweepOutboxState>([
    "signed",
    "submitting",
    "submission-uncertain",
    "submitted",
  ]);
  const operationIds = new Set<string>();
  const parsed = associations.map((association, position) => {
    const value = exactRecord(
      association,
      ["index", "operationId", "state", "transactionHash", "receipt"],
      "invalid-progress",
    );
    if (
      value.index !== position ||
      !Number.isSafeInteger(value.index) ||
      typeof value.operationId !== "string" ||
      !OPERATION_ID.test(value.operationId) ||
      typeof value.state !== "string" ||
      !states.has(value.state as SweepOutboxState) ||
      typeof value.receipt !== "string" ||
      !receipts.has(value.receipt as SweepReceiptState) ||
      (value.transactionHash !== null &&
        (typeof value.transactionHash !== "string" ||
          !FINGERPRINT.test(value.transactionHash))) ||
      signedStates.has(value.state as SweepOutboxState) !==
        (value.transactionHash !== null) ||
      (value.receipt !== "not-observed" && value.state !== "submitted") ||
      operationIds.has(value.operationId)
    ) {
      fail("invalid-progress");
    }
    operationIds.add(value.operationId);
    return Object.freeze({
      index: value.index,
      operationId: value.operationId as `txop:${string}`,
      state: value.state as SweepOutboxState,
      transactionHash: value.transactionHash as `0x${string}` | null,
      receipt: value.receipt as SweepReceiptState,
    });
  });
  if (
    parsed.some(
      (association, index) =>
        index < parsed.length - 1 && association.state !== "submitted",
    )
  ) {
    fail("invalid-progress");
  }

  let confirmedCount = 0;
  const confirmedPrefix: SweepConfirmedCall[] = [];
  const snapshotConfirmedPrefix = () => Object.freeze([...confirmedPrefix]);
  for (const association of parsed) {
    if (association.receipt === "succeeded") {
      if (association.index !== confirmedCount) fail("invalid-progress");
      if (association.transactionHash === null) fail("invalid-progress");
      confirmedPrefix.push(
        Object.freeze({
          index: association.index,
          operationId: association.operationId,
          transactionHash: association.transactionHash,
        }),
      );
      confirmedCount += 1;
      continue;
    }
    if (association.index !== confirmedCount) fail("invalid-progress");
    if (association.receipt === "reverted") {
      return Object.freeze({
        status: "confirmed-reverted",
        confirmedCount,
        confirmedPrefix: snapshotConfirmedPrefix(),
        nextIndex: association.index,
        operationId: association.operationId,
        transactionHash: association.transactionHash as `0x${string}`,
        automaticallyContinue: false,
      });
    }
    if (association.state === "signed") {
      return Object.freeze({
        status: "await-explicit-exact-submission",
        confirmedCount,
        confirmedPrefix: snapshotConfirmedPrefix(),
        nextIndex: association.index,
        operationId: association.operationId,
        transactionHash: association.transactionHash as `0x${string}`,
        automaticallyContinue: false,
      });
    }
    if (
      association.state === "submitted" ||
      association.state === "submitting" ||
      association.state === "submission-uncertain"
    ) {
      return Object.freeze({
        status: "receipt-reconciliation-required",
        confirmedCount,
        confirmedPrefix: snapshotConfirmedPrefix(),
        nextIndex: association.index,
        operationId: association.operationId,
        transactionHash: association.transactionHash as `0x${string}`,
        automaticallyContinue: false,
      });
    }
    return Object.freeze({
      status: "stopped-requires-fresh-review",
      confirmedCount,
      confirmedPrefix: snapshotConfirmedPrefix(),
      nextIndex: association.index,
      automaticallyContinue: false,
    });
  }
  if (confirmedCount === evidence.calls.length) {
    return Object.freeze({
      status: "completed",
      confirmedCount,
      confirmedPrefix: snapshotConfirmedPrefix(),
      nextIndex: null,
      automaticallyContinue: false,
    });
  }
  return Object.freeze({
    status: "stopped-requires-fresh-review",
    confirmedCount,
    confirmedPrefix: snapshotConfirmedPrefix(),
    nextIndex: confirmedCount,
    automaticallyContinue: false,
  });
}
