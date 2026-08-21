export const TRANSACTION_NOTIFICATION_DEFAULT = "off" as const;

export type TransactionNotificationPreference = "off" | "on";
/**
 * These are local monitoring outcomes, not finality or incoming-chain claims.
 * They never carry an address, amount, chain name, hash, or dapp identity.
 */
export type TerminalTransactionNotificationStatus =
  "confirmed" | "failed" | "reorged" | "long-pending" | "monitoring-stopped";

export interface TransactionNotificationSetting {
  readonly preference: TransactionNotificationPreference;
  readonly enabledAtMs: number | null;
}

export function revalidateTransactionNotificationPreference(
  candidate: unknown,
): TransactionNotificationPreference {
  if (candidate === "off" || candidate === "on") return candidate;
  throw new Error("Invalid transaction notification preference");
}

export function revalidateTerminalTransactionNotificationStatus(
  candidate: unknown,
): TerminalTransactionNotificationStatus {
  if (
    candidate === "confirmed" ||
    candidate === "failed" ||
    candidate === "reorged" ||
    candidate === "long-pending" ||
    candidate === "monitoring-stopped"
  ) {
    return candidate;
  }
  throw new Error("Invalid terminal transaction notification status");
}

export function revalidateTransactionNotificationSetting(
  candidate: unknown,
): TransactionNotificationSetting {
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
    throw new Error("Invalid transaction notification setting");
  }
  const value = candidate as Record<string, unknown>;
  const preference = revalidateTransactionNotificationPreference(
    value.preference,
  );
  const enabledAtMs = value.enabledAtMs;
  if (
    Object.keys(value).length !== 2 ||
    (preference === "off" && enabledAtMs !== null) ||
    (preference === "on" &&
      (typeof enabledAtMs !== "number" ||
        !Number.isSafeInteger(enabledAtMs) ||
        enabledAtMs <= 0))
  ) {
    throw new Error("Invalid transaction notification setting");
  }
  return Object.freeze({
    preference,
    enabledAtMs: enabledAtMs as number | null,
  });
}
