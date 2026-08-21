import type { SQLiteDatabase } from "expo-sqlite";

import {
  revalidateTransactionNotificationPreference,
  revalidateTransactionNotificationSetting,
  revalidateTerminalTransactionNotificationStatus,
  type TerminalTransactionNotificationStatus,
  type TransactionNotificationPreference,
  type TransactionNotificationSetting,
} from "../../domain/transactionNotificationPreference";

interface PreferenceRow {
  readonly singleton: unknown;
  readonly preference: unknown;
  readonly enabled_at: unknown;
}

interface ReservationRow {
  readonly operation_id: unknown;
  readonly hash: unknown;
  readonly terminal_status: unknown;
  readonly reserved_at: unknown;
}

export const MAX_TERMINAL_TRANSACTION_NOTIFICATION_RESERVATIONS = 1_000;

export interface TerminalTransactionNotificationReservation {
  readonly operationId: `txop:${string}`;
  readonly hash: `0x${string}`;
  readonly terminalStatus: TerminalTransactionNotificationStatus;
  readonly reservedAtMs: number;
}

const OPERATION_ID = /^txop:[0-9a-f]{32}$/;
const HASH = /^0x[0-9a-f]{64}$/;
const listeners = new Set<() => void>();

function fail(): never {
  throw new Error("Transaction notification preference is corrupt");
}

/** Post-commit process-local refresh signal; callers must reread SQLite. */
export function subscribeToTransactionNotificationPreference(
  listener: () => void,
): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** For one larger caller-owned transaction that has already committed. */
export function notifyTransactionNotificationPreferenceChanged(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // One consumer cannot block another local preference refresh.
    }
  }
}

function revalidateReservation(
  candidate: unknown,
): TerminalTransactionNotificationReservation {
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
    return fail();
  }
  const value = candidate as Record<string, unknown>;
  const reservedAtMs = value.reservedAtMs;
  if (
    Object.keys(value).length !== 4 ||
    typeof value.operationId !== "string" ||
    !OPERATION_ID.test(value.operationId) ||
    typeof value.hash !== "string" ||
    !HASH.test(value.hash) ||
    typeof reservedAtMs !== "number" ||
    !Number.isSafeInteger(reservedAtMs) ||
    reservedAtMs <= 0
  ) {
    return fail();
  }
  let terminalStatus: TerminalTransactionNotificationStatus;
  try {
    terminalStatus = revalidateTerminalTransactionNotificationStatus(
      value.terminalStatus,
    );
  } catch {
    return fail();
  }
  return Object.freeze({
    operationId: value.operationId as `txop:${string}`,
    hash: value.hash as `0x${string}`,
    terminalStatus,
    reservedAtMs,
  });
}

function decode(
  rows: readonly PreferenceRow[],
): TransactionNotificationSetting {
  if (rows.length !== 1 || rows[0]?.singleton !== 1) return fail();
  try {
    return revalidateTransactionNotificationSetting({
      preference: rows[0].preference,
      enabledAtMs: rows[0].enabled_at,
    });
  } catch {
    return fail();
  }
}

async function read(
  database: SQLiteDatabase,
): Promise<TransactionNotificationSetting> {
  return decode(
    await database.getAllAsync<PreferenceRow>(
      "SELECT singleton, preference, enabled_at FROM transaction_notification_preferences",
    ),
  );
}

/** Reads the on-device opt-in only; this does not request OS permission. */
export async function readTransactionNotificationPreference(
  database: SQLiteDatabase,
): Promise<TransactionNotificationSetting> {
  return read(database);
}

/** Persists the local opt-in only; notification delivery is intentionally separate. */
export async function setTransactionNotificationPreference(
  database: SQLiteDatabase,
  candidate: unknown,
  enabledAtMs = Date.now(),
): Promise<TransactionNotificationSetting> {
  let preference: TransactionNotificationPreference;
  try {
    preference = revalidateTransactionNotificationPreference(candidate);
  } catch {
    return fail();
  }
  if (
    preference === "on" &&
    (!Number.isSafeInteger(enabledAtMs) || enabledAtMs <= 0)
  ) {
    return fail();
  }
  let persisted: TransactionNotificationSetting | undefined;
  let changed = false;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const current = await read(transaction);
    if (current.preference === preference) {
      persisted = current;
      return;
    }
    const next = revalidateTransactionNotificationSetting({
      preference,
      enabledAtMs: preference === "on" ? enabledAtMs : null,
    });
    const result = await transaction.runAsync(
      `UPDATE transaction_notification_preferences
       SET preference = $preference, enabled_at = $enabledAt
       WHERE singleton = 1`,
      { $preference: next.preference, $enabledAt: next.enabledAtMs },
    );
    if (result.changes !== 1) fail();
    persisted = await read(transaction);
    if (
      persisted.preference !== next.preference ||
      persisted.enabledAtMs !== next.enabledAtMs
    ) {
      fail();
    }
    changed = true;
  });
  if (!persisted) return fail();
  if (changed) notifyTransactionNotificationPreferenceChanged();
  return persisted;
}

/**
 * Durably claims one terminal operation before any OS scheduling attempt.
 * A later scheduler failure is intentionally at-most-once rather than a retry.
 */
export async function reserveTerminalTransactionNotification(
  database: SQLiteDatabase,
  candidate: unknown,
): Promise<boolean> {
  const reservation = revalidateReservation(candidate);
  let inserted = false;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const operation = await transaction.getAllAsync<{
      readonly hash: unknown;
    }>(
      "SELECT hash FROM transaction_operations WHERE operation_id = $operationId",
      { $operationId: reservation.operationId },
    );
    if (operation.length !== 1 || operation[0]?.hash !== reservation.hash) {
      return fail();
    }
    const rows = await transaction.getAllAsync<ReservationRow>(
      `SELECT operation_id, hash, terminal_status, reserved_at
       FROM transaction_notification_reservations
       ORDER BY reserved_at ASC LIMIT ${MAX_TERMINAL_TRANSACTION_NOTIFICATION_RESERVATIONS + 1}`,
    );
    if (rows.length > MAX_TERMINAL_TRANSACTION_NOTIFICATION_RESERVATIONS) {
      return fail();
    }
    const existing = rows.some(
      (row) =>
        row.operation_id === reservation.operationId &&
        row.hash === reservation.hash &&
        row.terminal_status === reservation.terminalStatus,
    );
    if (existing) return;
    if (rows.length >= MAX_TERMINAL_TRANSACTION_NOTIFICATION_RESERVATIONS) {
      return fail();
    }
    const result = await transaction.runAsync(
      `INSERT INTO transaction_notification_reservations (
         operation_id, hash, terminal_status, reserved_at
       ) VALUES ($operationId, $hash, $terminalStatus, $reservedAt)`,
      {
        $operationId: reservation.operationId,
        $hash: reservation.hash,
        $terminalStatus: reservation.terminalStatus,
        $reservedAt: reservation.reservedAtMs,
      },
    );
    if (result.changes !== 1) return fail();
    inserted = true;
  });
  return inserted;
}
