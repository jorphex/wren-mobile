import type { SQLiteDatabase } from "expo-sqlite";
import { getAddress } from "ethers";

import { canonicalizeEip155ChainId } from "../../domain/chain";

export const MAX_WALLET_CONNECT_ACTIVITY_EVENTS = 500;

export type WalletConnectActivityMethodClass =
  | "accounts"
  | "personal-sign"
  | "eip712"
  | "send-transaction"
  | "wallet-call"
  | "chain";
export type WalletConnectActivityOutcome =
  "approved" | "rejected" | "unavailable" | "uncertain";

export interface WalletConnectActivityEventInput {
  readonly methodClass: WalletConnectActivityMethodClass;
  readonly outcome: WalletConnectActivityOutcome;
  readonly accountId: string;
  readonly accountAddress: string;
  readonly chainId: string;
  readonly occurredAtMs: number;
  /** A local opaque id; never derive it from a session topic or request id. */
  readonly eventId: string;
}

/** Narrow callback shape consumed by the WalletConnect transport. */
export type WalletConnectActivityRecorder = (
  input: Omit<WalletConnectActivityEventInput, "eventId">,
) => Promise<void>;

export interface WalletConnectActivityEvent {
  readonly activityId: `wcevt:${string}`;
  readonly accountId: string;
  readonly accountAddress: string;
  readonly chainId: `eip155:${string}`;
  readonly methodClass: WalletConnectActivityMethodClass;
  readonly outcome: WalletConnectActivityOutcome;
  readonly occurredAtMs: number;
}

const EVENT_ID = /^wcevt:[0-9a-f]{32}$/u;
const METHODS = new Set<WalletConnectActivityMethodClass>([
  "accounts",
  "personal-sign",
  "eip712",
  "send-transaction",
  "wallet-call",
  "chain",
]);
const OUTCOMES = new Set<WalletConnectActivityOutcome>([
  "approved",
  "rejected",
  "unavailable",
  "uncertain",
]);

function fail(): never {
  throw new Error("Invalid WalletConnect Activity event");
}

function validate(
  input: WalletConnectActivityEventInput,
): WalletConnectActivityEvent {
  if (
    !EVENT_ID.test(input.eventId) ||
    typeof input.accountId !== "string" ||
    input.accountId.length === 0 ||
    input.accountId.length > 256 ||
    !METHODS.has(input.methodClass) ||
    !OUTCOMES.has(input.outcome) ||
    !Number.isSafeInteger(input.occurredAtMs) ||
    input.occurredAtMs <= 0
  ) {
    return fail();
  }
  let address: string;
  let chainId: `eip155:${string}`;
  try {
    address = getAddress(input.accountAddress);
    chainId = canonicalizeEip155ChainId(input.chainId);
  } catch {
    return fail();
  }
  return Object.freeze({
    activityId: input.eventId as `wcevt:${string}`,
    accountId: input.accountId,
    accountAddress: address,
    chainId,
    methodClass: input.methodClass,
    outcome: input.outcome,
    occurredAtMs: input.occurredAtMs,
  });
}

/**
 * Stores a deliberately lossy projection after terminal request settlement.
 * Callers must not pass a topic, request id/fingerprint, requester, params,
 * signature, response, or payload into this boundary.
 */
export async function recordWalletConnectActivityEvent(
  database: SQLiteDatabase,
  input: WalletConnectActivityEventInput,
): Promise<void> {
  const event = validate(input);
  await database.withExclusiveTransactionAsync(async (transaction) => {
    await transaction.runAsync(
      `INSERT INTO wallet_connect_request_events (
         event_id, account_id, account_address, chain_id,
         method_class, outcome, occurred_at
       ) VALUES (
         $eventId, $accountId, $accountAddress, $chainId,
         $methodClass, $outcome, $occurredAt
       ) ON CONFLICT(event_id) DO NOTHING`,
      {
        $eventId: event.activityId,
        $accountId: event.accountId,
        $accountAddress: event.accountAddress,
        $chainId: event.chainId,
        $methodClass: event.methodClass,
        $outcome: event.outcome,
        $occurredAt: event.occurredAtMs,
      },
    );
    await transaction.runAsync(
      `DELETE FROM wallet_connect_request_events
       WHERE event_id IN (
         SELECT event_id FROM wallet_connect_request_events
         ORDER BY occurred_at DESC, event_id ASC
         LIMIT -1 OFFSET ${MAX_WALLET_CONNECT_ACTIVITY_EVENTS}
       )`,
    );
  });
}

function randomEventId(bytes: Uint8Array): `wcevt:${string}` {
  if (!(bytes instanceof Uint8Array) || bytes.length !== 16) {
    throw new Error("Secure random source is unavailable");
  }
  return `wcevt:${Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join("")}`;
}

export function createSqliteWalletConnectActivityRecorder(
  database: SQLiteDatabase,
  randomBytes: (length: number) => Promise<Uint8Array>,
): WalletConnectActivityRecorder {
  if (typeof randomBytes !== "function") {
    throw new Error("Secure random source is unavailable");
  }
  return async (input) =>
    recordWalletConnectActivityEvent(database, {
      ...input,
      eventId: randomEventId(await randomBytes(16)),
    });
}

interface EventRow {
  readonly event_id: unknown;
  readonly account_id: unknown;
  readonly account_address: unknown;
  readonly chain_id: unknown;
  readonly method_class: unknown;
  readonly outcome: unknown;
  readonly occurred_at: unknown;
}

export async function listWalletConnectActivityEvents(
  database: SQLiteDatabase,
): Promise<readonly WalletConnectActivityEvent[]> {
  const rows = await database.getAllAsync<EventRow>(
    `SELECT event_id, account_id, account_address, chain_id,
            method_class, outcome, occurred_at
     FROM wallet_connect_request_events
     ORDER BY occurred_at DESC, event_id ASC
     LIMIT ${MAX_WALLET_CONNECT_ACTIVITY_EVENTS + 1}`,
  );
  if (rows.length > MAX_WALLET_CONNECT_ACTIVITY_EVENTS) {
    throw new Error("WalletConnect Activity capacity is corrupt");
  }
  return Object.freeze(
    rows.map((row) =>
      validate({
        eventId: row.event_id as string,
        accountId: row.account_id as string,
        accountAddress: row.account_address as string,
        chainId: row.chain_id as string,
        methodClass: row.method_class as WalletConnectActivityMethodClass,
        outcome: row.outcome as WalletConnectActivityOutcome,
        occurredAtMs: row.occurred_at as number,
      }),
    ),
  );
}

/** Local privacy clear intentionally keeps discovery cursors, so old logs do not reappear. */
export async function clearSupplementalActivityHistory(
  database: SQLiteDatabase,
): Promise<void> {
  await database.withExclusiveTransactionAsync(async (transaction) => {
    await transaction.runAsync("DELETE FROM wallet_connect_request_events");
    await transaction.runAsync("DELETE FROM incoming_erc20_activity");
  });
}
