import { getAddress } from "ethers";

import { canonicalizeEip155ChainId, type Eip155ChainId } from "./chain";
import { MAX_WALLET_CALL_INTENT_TTL_SECONDS } from "./walletCallIntent";

export const MAX_WALLET_CALL_STATUS_RETENTION_SECONDS = 24 * 60 * 60;
export const MAX_WALLET_CALL_STATUS_ID_BYTES = 4_096;
export const MAX_WALLET_CALL_STATUS_CALLS = 4;

const TOPIC = /^[0-9a-f]{64}$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
// This dormant boundary deliberately has no receipt persistence. EIP-5792
// requires receipts for 200, 500, and 600, so those chain-evidenced states are
// not representable until an execution layer can retain their exact subset.
const STATUS_CODES = new Set([100, 400]);

export type WalletCallStatusCode = 100 | 400;
export type WalletCallTerminalStatusCode = 400;

export class WalletCallStatusError extends Error {
  constructor(
    readonly code: "invalid-scope" | "invalid-record" | "invalid-clock",
  ) {
    super(code);
    this.name = "WalletCallStatusError";
  }
}

export interface WalletCallStatusScope {
  readonly topic: string;
  readonly account: string;
  readonly chainId: Eip155ChainId;
  /** Exact session authority expiry captured at batch admission. */
  readonly authorityExpiresAt: number;
}

export interface WalletCallStatusRecord extends WalletCallStatusScope {
  readonly id: string;
  readonly callCount: number;
  readonly status: WalletCallStatusCode;
  readonly createdAt: number;
  readonly updatedAt: number;
  /** Exactly 24 hours after admission, independent of request/session expiry. */
  readonly expiresAt: number;
}

export interface WalletCallStatusResult {
  readonly version: "2.0.0";
  readonly id: string;
  readonly chainId: `0x${string}`;
  readonly status: WalletCallStatusCode;
  readonly atomic: false;
}

type PlainRecord = Record<string, unknown>;

function fail(code: WalletCallStatusError["code"]): never {
  throw new WalletCallStatusError(code);
}

function ownDataRecord(
  candidate: unknown,
  keys: readonly string[],
  code: WalletCallStatusError["code"],
): PlainRecord {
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
    const snapshot = Object.create(null) as PlainRecord;
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(candidate, key);
      if (!descriptor?.enumerable || !("value" in descriptor)) fail(code);
      snapshot[key] = descriptor.value;
    }
    return snapshot;
  } catch {
    fail(code);
  }
}

function validUnicode(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const unit = value.charCodeAt(index);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
      index += 1;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      return false;
    }
  }
  return true;
}

function id(value: unknown, code: WalletCallStatusError["code"]): string {
  if (typeof value !== "string" || value.length === 0 || !validUnicode(value)) {
    fail(code);
  }
  try {
    if (
      new TextEncoder().encode(value).byteLength >
      MAX_WALLET_CALL_STATUS_ID_BYTES
    ) {
      fail(code);
    }
  } catch {
    fail(code);
  }
  return value;
}

function time(value: unknown, code: WalletCallStatusError["code"]): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) fail(code);
  return value as number;
}

function account(value: unknown, code: WalletCallStatusError["code"]): string {
  if (typeof value !== "string" || !ADDRESS.test(value)) fail(code);
  try {
    const checksummed = getAddress(value);
    if (checksummed !== value) fail(code);
    return checksummed;
  } catch {
    fail(code);
  }
}

function chain(
  value: unknown,
  code: WalletCallStatusError["code"],
): Eip155ChainId {
  try {
    return canonicalizeEip155ChainId(value);
  } catch {
    fail(code);
  }
}

function code(
  value: unknown,
  failure: WalletCallStatusError["code"],
): WalletCallStatusCode {
  if (!STATUS_CODES.has(value as number)) fail(failure);
  return value as WalletCallStatusCode;
}

export function createWalletCallStatusScope(
  candidate: unknown,
  nowSeconds: number,
): WalletCallStatusScope {
  if (!Number.isSafeInteger(nowSeconds) || nowSeconds < 0) {
    fail("invalid-clock");
  }
  const value = ownDataRecord(
    candidate,
    ["topic", "account", "chainId", "authorityExpiresAt"],
    "invalid-scope",
  );
  const authorityExpiresAt = time(value.authorityExpiresAt, "invalid-scope");
  if (
    authorityExpiresAt <= nowSeconds ||
    authorityExpiresAt - nowSeconds > MAX_WALLET_CALL_INTENT_TTL_SECONDS
  ) {
    fail("invalid-scope");
  }
  if (typeof value.topic !== "string" || !TOPIC.test(value.topic)) {
    fail("invalid-scope");
  }
  return Object.freeze({
    topic: value.topic,
    account: account(value.account, "invalid-scope"),
    chainId: chain(value.chainId, "invalid-scope"),
    authorityExpiresAt,
  });
}

export function createWalletCallStatusRecord(
  candidate: unknown,
): WalletCallStatusRecord {
  const value = ownDataRecord(
    candidate,
    [
      "id",
      "topic",
      "account",
      "chainId",
      "authorityExpiresAt",
      "callCount",
      "status",
      "createdAt",
      "updatedAt",
      "expiresAt",
    ],
    "invalid-record",
  );
  const createdAt = time(value.createdAt, "invalid-record");
  const updatedAt = time(value.updatedAt, "invalid-record");
  const expiresAt = time(value.expiresAt, "invalid-record");
  const authorityExpiresAt = time(value.authorityExpiresAt, "invalid-record");
  if (
    updatedAt < createdAt ||
    updatedAt > expiresAt ||
    authorityExpiresAt <= createdAt ||
    authorityExpiresAt - createdAt > MAX_WALLET_CALL_INTENT_TTL_SECONDS ||
    expiresAt - createdAt !== MAX_WALLET_CALL_STATUS_RETENTION_SECONDS ||
    !Number.isSafeInteger(value.callCount) ||
    (value.callCount as number) < 1 ||
    (value.callCount as number) > MAX_WALLET_CALL_STATUS_CALLS ||
    typeof value.topic !== "string" ||
    !TOPIC.test(value.topic)
  ) {
    fail("invalid-record");
  }
  return Object.freeze({
    id: id(value.id, "invalid-record"),
    topic: value.topic,
    account: account(value.account, "invalid-record"),
    chainId: chain(value.chainId, "invalid-record"),
    authorityExpiresAt,
    callCount: value.callCount as number,
    status: code(value.status, "invalid-record"),
    createdAt,
    updatedAt,
    expiresAt,
  });
}

export function createPendingWalletCallStatus(
  scope: WalletCallStatusScope,
  batchId: string,
  callCount: number,
  nowSeconds: number,
): WalletCallStatusRecord {
  if (!Number.isSafeInteger(nowSeconds) || nowSeconds < 0) {
    fail("invalid-clock");
  }
  return createWalletCallStatusRecord({
    id: batchId,
    ...scope,
    callCount,
    status: 100,
    createdAt: nowSeconds,
    updatedAt: nowSeconds,
    expiresAt: nowSeconds + MAX_WALLET_CALL_STATUS_RETENTION_SECONDS,
  });
}

export function transitionWalletCallStatus(
  record: WalletCallStatusRecord,
  nextStatus: WalletCallTerminalStatusCode,
  nowSeconds: number,
): WalletCallStatusRecord | undefined {
  if (!Number.isSafeInteger(nowSeconds) || nowSeconds < 0) {
    fail("invalid-clock");
  }
  if (nextStatus !== 400) fail("invalid-record");
  if (nowSeconds >= record.expiresAt) return undefined;
  if (record.status !== 100)
    return record.status === nextStatus ? record : undefined;
  return Object.freeze({
    ...record,
    status: nextStatus,
    updatedAt: Math.max(nowSeconds, record.updatedAt),
  });
}

export function walletCallStatusResult(
  record: WalletCallStatusRecord,
): WalletCallStatusResult {
  return Object.freeze({
    version: "2.0.0",
    id: record.id,
    chainId: `0x${BigInt(record.chainId.slice("eip155:".length)).toString(16)}`,
    status: record.status,
    atomic: false,
  });
}

export function sameWalletCallStatusScope(
  left: WalletCallStatusScope,
  right: WalletCallStatusScope,
): boolean {
  return (
    left.topic === right.topic &&
    left.account === right.account &&
    left.chainId === right.chainId
  );
}
