import { canonicalizeEip155ChainId, type Eip155ChainId } from "./chain";
import { getAddress } from "ethers";
import { MAX_WALLET_CALL_INTENT_TTL_SECONDS } from "./walletCallIntent";
import {
  MAX_WALLET_CALL_STATUS_CALLS,
  MAX_WALLET_CALL_STATUS_ID_BYTES,
  MAX_WALLET_CALL_STATUS_RETENTION_SECONDS,
  type WalletCallStatusScope,
} from "./walletCallStatus";

export type WalletCallOnchainStatusCode = 200 | 500 | 600;
export type WalletCallDurableStatusCode = 100 | 200 | 400 | 500 | 600;

export const MAX_WALLET_CALL_RECEIPT_LOGS = 64;
export const MAX_WALLET_CALL_RECEIPT_LOG_TOPICS = 4;
export const MAX_WALLET_CALL_RECEIPT_LOG_DATA_BYTES = 8 * 1024;
export const MAX_WALLET_CALL_RECEIPT_PAYLOAD_BYTES = 64 * 1024;

export interface WalletCallReceiptLog {
  readonly address: `0x${string}`;
  readonly data: `0x${string}`;
  readonly topics: readonly `0x${string}`[];
}

export interface WalletCallReceipt {
  readonly logs: readonly WalletCallReceiptLog[];
  readonly status: "0x0" | "0x1";
  readonly blockHash: `0x${string}`;
  readonly blockNumber: `0x${string}`;
  readonly gasUsed: `0x${string}`;
  readonly transactionHash: `0x${string}`;
}

export interface WalletCallOperationRecord extends WalletCallStatusScope {
  readonly id: string;
  readonly callCount: number;
  readonly status: WalletCallDurableStatusCode;
  readonly receipts: readonly WalletCallReceipt[];
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly expiresAt: number;
}

export interface WalletCallOperationStatusResult {
  readonly version: "2.0.0";
  readonly id: string;
  readonly chainId: `0x${string}`;
  readonly status: WalletCallDurableStatusCode;
  readonly atomic: false;
  readonly receipts?: readonly WalletCallReceipt[];
}

export class WalletCallReceiptError extends Error {
  constructor(readonly code: "invalid-receipt" | "invalid-record") {
    super(code);
    this.name = "WalletCallReceiptError";
  }
}

const HASH = /^0x[0-9a-f]{64}$/u;
const QUANTITY = /^0x(?:0|[1-9a-f][0-9a-f]*)$/u;
const TOPIC = /^[0-9a-f]{64}$/u;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/u;
const LOWER_ADDRESS = /^0x[0-9a-f]{40}$/u;
const DATA = /^0x(?:[0-9a-f]{2})*$/u;
const DURABLE_STATUSES = new Set<WalletCallDurableStatusCode>([
  100, 200, 400, 500, 600,
]);

function fail(code: WalletCallReceiptError["code"]): never {
  throw new WalletCallReceiptError(code);
}

function plain(
  value: unknown,
  keys: readonly string[],
  code: WalletCallReceiptError["code"],
): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail(code);
  try {
    const object = value as object;
    if (
      (Object.getPrototypeOf(object) !== Object.prototype &&
        Object.getPrototypeOf(object) !== null) ||
      Reflect.ownKeys(object).length !== keys.length ||
      Reflect.ownKeys(object).some(
        (key) => typeof key !== "string" || !keys.includes(key),
      )
    )
      fail(code);
    const result = Object.create(null) as Record<string, unknown>;
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(object, key);
      if (!descriptor?.enumerable || !("value" in descriptor)) fail(code);
      result[key] = descriptor.value;
    }
    return result;
  } catch {
    fail(code);
  }
}

function unicode(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const unit = value.charCodeAt(index);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
      index += 1;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) return false;
  }
  return true;
}

function id(value: unknown, code: WalletCallReceiptError["code"]): string {
  if (typeof value !== "string" || value.length === 0 || !unicode(value))
    fail(code);
  if (
    new TextEncoder().encode(value).byteLength > MAX_WALLET_CALL_STATUS_ID_BYTES
  )
    fail(code);
  return value;
}

function time(value: unknown, code: WalletCallReceiptError["code"]): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) fail(code);
  return value as number;
}

function canonicalChain(
  value: unknown,
  code: WalletCallReceiptError["code"],
): Eip155ChainId {
  try {
    return canonicalizeEip155ChainId(value);
  } catch {
    return fail(code);
  }
}

function canonicalAccount(
  value: unknown,
  code: WalletCallReceiptError["code"],
): string {
  if (typeof value !== "string" || !ADDRESS.test(value)) fail(code);
  try {
    const checksummed = getAddress(value);
    if (checksummed !== value) fail(code);
    return checksummed;
  } catch {
    return fail(code);
  }
}

/**
 * Revalidates a persisted lookup scope without treating session expiry as a
 * status-retention expiry. Only initial admission checks live authority.
 */
export function revalidateWalletCallOperationScope(
  candidate: unknown,
): WalletCallStatusScope {
  const value = plain(
    candidate,
    ["topic", "account", "chainId", "authorityExpiresAt"],
    "invalid-record",
  );
  const authorityExpiresAt = time(value.authorityExpiresAt, "invalid-record");
  if (
    authorityExpiresAt <= 0 ||
    typeof value.topic !== "string" ||
    !TOPIC.test(value.topic)
  ) {
    fail("invalid-record");
  }
  return Object.freeze({
    topic: value.topic,
    account: canonicalAccount(value.account, "invalid-record"),
    chainId: canonicalChain(value.chainId, "invalid-record"),
    authorityExpiresAt,
  });
}

export function createWalletCallReceiptLog(
  candidate: unknown,
): WalletCallReceiptLog {
  const value = plain(
    candidate,
    ["address", "data", "topics"],
    "invalid-receipt",
  );
  if (
    typeof value.address !== "string" ||
    !LOWER_ADDRESS.test(value.address) ||
    typeof value.data !== "string" ||
    !DATA.test(value.data) ||
    (value.data.length - 2) / 2 > MAX_WALLET_CALL_RECEIPT_LOG_DATA_BYTES ||
    !Array.isArray(value.topics) ||
    value.topics.length > MAX_WALLET_CALL_RECEIPT_LOG_TOPICS ||
    value.topics.some((topic) => typeof topic !== "string" || !HASH.test(topic))
  )
    fail("invalid-receipt");
  return Object.freeze({
    address: value.address as `0x${string}`,
    data: value.data as `0x${string}`,
    topics: Object.freeze([...(value.topics as `0x${string}`[])]),
  });
}

/** Validates only the EIP-5792 receipt fields, including relevant logs. */
export function createWalletCallReceipt(candidate: unknown): WalletCallReceipt {
  const value = plain(
    candidate,
    [
      "logs",
      "status",
      "blockHash",
      "blockNumber",
      "gasUsed",
      "transactionHash",
    ],
    "invalid-receipt",
  );
  if (
    !Array.isArray(value.logs) ||
    value.logs.length > MAX_WALLET_CALL_RECEIPT_LOGS ||
    (value.status !== "0x0" && value.status !== "0x1") ||
    typeof value.blockHash !== "string" ||
    !HASH.test(value.blockHash) ||
    typeof value.blockNumber !== "string" ||
    !QUANTITY.test(value.blockNumber) ||
    typeof value.gasUsed !== "string" ||
    !QUANTITY.test(value.gasUsed) ||
    typeof value.transactionHash !== "string" ||
    !HASH.test(value.transactionHash)
  )
    fail("invalid-receipt");
  const logs = value.logs.map(createWalletCallReceiptLog);
  if (
    new TextEncoder().encode(JSON.stringify([{ ...value, logs }])).byteLength >
    MAX_WALLET_CALL_RECEIPT_PAYLOAD_BYTES
  )
    fail("invalid-receipt");
  return Object.freeze({
    logs: Object.freeze(logs),
    status: value.status,
    blockHash: value.blockHash as `0x${string}`,
    blockNumber: value.blockNumber as `0x${string}`,
    gasUsed: value.gasUsed as `0x${string}`,
    transactionHash: value.transactionHash as `0x${string}`,
  });
}

/** Strict durable representation; the old AsyncStorage status document stays receipt-free. */
export function createWalletCallOperationRecord(
  candidate: unknown,
): WalletCallOperationRecord {
  const value = plain(
    candidate,
    [
      "id",
      "topic",
      "account",
      "chainId",
      "authorityExpiresAt",
      "callCount",
      "status",
      "receipts",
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
    typeof value.topic !== "string" ||
    !TOPIC.test(value.topic) ||
    typeof value.account !== "string" ||
    !ADDRESS.test(value.account) ||
    !Number.isSafeInteger(value.callCount) ||
    (value.callCount as number) < 1 ||
    (value.callCount as number) > MAX_WALLET_CALL_STATUS_CALLS ||
    !DURABLE_STATUSES.has(value.status as WalletCallDurableStatusCode) ||
    !Array.isArray(value.receipts) ||
    value.receipts.length > MAX_WALLET_CALL_STATUS_CALLS ||
    updatedAt < createdAt ||
    updatedAt > expiresAt ||
    authorityExpiresAt <= createdAt ||
    authorityExpiresAt - createdAt > MAX_WALLET_CALL_INTENT_TTL_SECONDS ||
    expiresAt - createdAt !== MAX_WALLET_CALL_STATUS_RETENTION_SECONDS
  )
    fail("invalid-record");
  const receipts = value.receipts.map(createWalletCallReceipt);
  if (
    receipts.reduce((count, receipt) => count + receipt.logs.length, 0) >
      MAX_WALLET_CALL_RECEIPT_LOGS ||
    new TextEncoder().encode(JSON.stringify(receipts)).byteLength >
      MAX_WALLET_CALL_RECEIPT_PAYLOAD_BYTES
  )
    fail("invalid-record");
  const status = value.status as WalletCallDurableStatusCode;
  const successes = receipts.filter(
    (receipt) => receipt.status === "0x1",
  ).length;
  if (
    ((status === 100 || status === 400) && receipts.length !== 0) ||
    (status === 200 &&
      (receipts.length !== value.callCount || successes !== receipts.length)) ||
    (status === 500 && (receipts.length === 0 || successes !== 0)) ||
    (status === 600 &&
      (successes === 0 ||
        (successes === receipts.length && receipts.length === value.callCount)))
  )
    fail("invalid-record");
  return Object.freeze({
    id: id(value.id, "invalid-record"),
    topic: value.topic,
    account: canonicalAccount(value.account, "invalid-record"),
    chainId: canonicalChain(value.chainId, "invalid-record"),
    authorityExpiresAt,
    callCount: value.callCount as number,
    status,
    receipts: Object.freeze(receipts),
    createdAt,
    updatedAt,
    expiresAt,
  });
}

export function walletCallOperationStatusResult(
  record: WalletCallOperationRecord,
): WalletCallOperationStatusResult {
  const result: WalletCallOperationStatusResult = {
    version: "2.0.0",
    id: record.id,
    chainId: `0x${BigInt(record.chainId.slice("eip155:".length)).toString(16)}`,
    status: record.status,
    atomic: false,
  };
  return record.receipts.length === 0
    ? Object.freeze(result)
    : Object.freeze({ ...result, receipts: record.receipts });
}
