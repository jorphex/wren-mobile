import type { ActivityTimelineSnapshot } from "./activityTimeline";
import type {
  TerminalTransactionNotificationStatus,
  TransactionNotificationSetting,
} from "../domain/transactionNotificationPreference";
import { revalidateTransactionNotificationSetting } from "../domain/transactionNotificationPreference";

export const MAX_TRANSACTION_NOTIFICATIONS_PER_CYCLE = 24;
export const LONG_PENDING_TRANSACTION_NOTIFICATION_MS = 24 * 60 * 60 * 1_000;
export const LOCAL_TRANSACTION_NOTIFICATION_KIND =
  "wren-transaction-terminal-v1" as const;

export interface TerminalTransactionNotificationReservation {
  readonly operationId: `txop:${string}`;
  readonly hash: `0x${string}`;
  readonly terminalStatus: TerminalTransactionNotificationStatus;
  readonly reservedAtMs: number;
}

export interface LocalTransactionNotification {
  readonly operationId: TerminalTransactionNotificationReservation["operationId"];
  readonly terminalStatus: TerminalTransactionNotificationStatus;
  readonly title:
    | "Transaction confirmed"
    | "Transaction failed"
    | "Transaction status changed"
    | "Transaction still pending"
    | "Transaction monitoring stopped";
  readonly body: "Open Activity for details.";
  readonly route: `/activity/${string}`;
}

export interface TransactionNotificationPorts {
  readonly readPreference: () => Promise<TransactionNotificationSetting>;
  readonly canPost: () => Promise<boolean>;
  readonly reserve: (
    reservation: TerminalTransactionNotificationReservation,
  ) => Promise<boolean>;
  readonly post: (notification: LocalTransactionNotification) => Promise<void>;
  /** Live lifecycle fence supplied by the root monitor. */
  readonly isBackground?: () => boolean;
  readonly signal?: AbortSignal;
  readonly nowMs?: () => number;
}

export interface TransactionNotificationCycleResult {
  readonly outcome:
    | "foreground"
    | "disabled"
    | "permission-unavailable"
    | "processed"
    | "unavailable";
  readonly candidates: number;
  readonly posted: number;
  readonly reserved: number;
}

export function isLocalTransactionNotificationData(
  candidate: unknown,
): candidate is Readonly<{
  kind: typeof LOCAL_TRANSACTION_NOTIFICATION_KIND;
  route: `/activity/${string}`;
}> {
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
    return false;
  }
  const value = candidate as Record<string, unknown>;
  return (
    Object.keys(value).length === 2 &&
    value.kind === LOCAL_TRANSACTION_NOTIFICATION_KIND &&
    typeof value.route === "string" &&
    OPERATION_ROUTE.test(value.route)
  );
}

const OPERATION_ID = /^txop:[0-9a-f]{32}$/u;
const HASH = /^0x[0-9a-f]{64}$/u;
const OPERATION_ROUTE = /^\/activity\/txop:[0-9a-f]{32}$/u;
const MAX_DATE_MILLISECONDS = 8_640_000_000_000_000;

function emptyResult(
  outcome: Exclude<TransactionNotificationCycleResult["outcome"], "processed">,
): TransactionNotificationCycleResult {
  return Object.freeze({ outcome, candidates: 0, posted: 0, reserved: 0 });
}

function notificationFor(
  operationId: TerminalTransactionNotificationReservation["operationId"],
  terminalStatus: TerminalTransactionNotificationStatus,
): LocalTransactionNotification {
  return Object.freeze({
    operationId,
    terminalStatus,
    title: notificationTitle(terminalStatus),
    body: "Open Activity for details.",
    route: `/activity/${operationId}`,
  });
}

function notificationTitle(
  outcome: TerminalTransactionNotificationStatus,
): LocalTransactionNotification["title"] {
  if (outcome === "confirmed") return "Transaction confirmed";
  if (outcome === "failed") return "Transaction failed";
  if (outcome === "reorged") return "Transaction status changed";
  if (outcome === "long-pending") return "Transaction still pending";
  return "Transaction monitoring stopped";
}

function candidates(
  snapshot: ActivityTimelineSnapshot,
  enabledAtMs: number,
  nowMs: number,
): readonly Readonly<{
  operationId: TerminalTransactionNotificationReservation["operationId"];
  hash: TerminalTransactionNotificationReservation["hash"];
  terminalStatus: TerminalTransactionNotificationStatus;
}>[] {
  if (
    (snapshot.phase !== "ready" && snapshot.phase !== "stale") ||
    !Array.isArray(snapshot.entries)
  ) {
    return Object.freeze([]);
  }
  return Object.freeze(
    snapshot.entries
      .flatMap((entry) => {
        const outcome = notificationOutcome(entry, nowMs);
        if (
          outcome === undefined ||
          entry.recordedSubmissionAt === null ||
          entry.recordedSubmissionAt < enabledAtMs ||
          !OPERATION_ID.test(entry.operationId) ||
          entry.transactionHash === null ||
          !HASH.test(entry.transactionHash)
        ) {
          return [];
        }
        return [
          Object.freeze({
            operationId: entry.operationId,
            hash: entry.transactionHash,
            terminalStatus: outcome,
          }),
        ];
      })
      .slice(0, MAX_TRANSACTION_NOTIFICATIONS_PER_CYCLE),
  );
}

function notificationOutcome(
  entry: ActivityTimelineSnapshot["entries"][number],
  nowMs: number,
): TerminalTransactionNotificationStatus | undefined {
  if (entry.networkSubmission !== "recorded") return;
  if (
    entry.status === "confirmed" &&
    entry.freshness === "fresh" &&
    !entry.reorged
  ) {
    return "confirmed";
  }
  if (
    entry.status === "failed" &&
    entry.freshness === "fresh" &&
    !entry.reorged
  ) {
    return "failed";
  }
  if (entry.status === "reorged" && entry.freshness === "fresh") {
    return "reorged";
  }
  if (
    entry.status === "submitted" &&
    entry.freshness === "fresh" &&
    entry.recordedSubmissionAt !== null &&
    nowMs - entry.recordedSubmissionAt >=
      LONG_PENDING_TRANSACTION_NOTIFICATION_MS
  ) {
    return "long-pending";
  }
  if (entry.status === "monitoring-stopped") return "monitoring-stopped";
  return;
}

function readTime(nowMs: () => number): number {
  const value = nowMs();
  if (
    !Number.isSafeInteger(value) ||
    value <= 0 ||
    value > MAX_DATE_MILLISECONDS
  ) {
    throw new Error("Invalid notification clock");
  }
  return value;
}

/**
 * Converts only fresh terminal configured-RPC evidence into a local alert.
 * The durable reservation happens before OS scheduling, favouring at-most-once
 * presentation over a duplicate after a crash or scheduler error.
 */
export async function processTransactionNotificationCycle(
  snapshot: ActivityTimelineSnapshot,
  appState: unknown,
  ports: TransactionNotificationPorts,
): Promise<TransactionNotificationCycleResult> {
  const isBackground = () =>
    appState === "background" &&
    ports.signal?.aborted !== true &&
    (ports.isBackground?.() ?? true);
  if (!isBackground()) return emptyResult("foreground");
  let enabledAtMs: number;
  try {
    const setting = revalidateTransactionNotificationSetting(
      await ports.readPreference(),
    );
    if (setting.preference !== "on" || setting.enabledAtMs === null) {
      return emptyResult("disabled");
    }
    if (!isBackground()) return emptyResult("foreground");
    enabledAtMs = setting.enabledAtMs;
    if (!(await ports.canPost())) {
      return emptyResult("permission-unavailable");
    }
    if (!isBackground()) return emptyResult("foreground");
  } catch {
    return emptyResult("unavailable");
  }

  let nowMs: number;
  try {
    nowMs = readTime(ports.nowMs ?? Date.now);
  } catch {
    return emptyResult("unavailable");
  }
  const pending = candidates(snapshot, enabledAtMs, nowMs);
  let posted = 0;
  let reserved = 0;
  for (const candidate of pending) {
    if (!isBackground()) break;
    let claimed = false;
    try {
      claimed = await ports.reserve({
        ...candidate,
        reservedAtMs: nowMs,
      });
    } catch {
      // Corrupt or unavailable persistence cannot safely admit OS delivery.
      continue;
    }
    if (!claimed) continue;
    reserved += 1;
    if (!isBackground()) break;
    try {
      await ports.post(
        notificationFor(candidate.operationId, candidate.terminalStatus),
      );
      posted += 1;
    } catch {
      // The reservation deliberately prevents retry-driven duplicate alerts.
    }
  }
  return Object.freeze({
    outcome: "processed",
    candidates: pending.length,
    posted,
    reserved,
  });
}
