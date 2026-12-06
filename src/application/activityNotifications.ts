import type {
  ActivityNotificationCategory,
  ActivityNotificationPreferences,
} from "../adapters/asyncStorage/notificationPreferences";
import { anyActivityNotificationCategoryEnabled } from "../adapters/asyncStorage/notificationPreferences";
import type {
  ActivityTimelineEntry,
  ActivityTimelineSnapshot,
} from "./activityTimeline";

export const ACTIVITY_ALERT_MAX_AGE_MS = 15 * 60 * 1_000;
export const MAX_ACTIVITY_NOTIFICATIONS_PER_CYCLE = 8;
export const LOCAL_ACTIVITY_NOTIFICATION_KIND =
  "wren-activity-local-v1" as const;

export type LocalActivityNotificationTitle =
  | "Incoming transfer received"
  | "External account activity"
  | "Watch account activity";

export interface LocalActivityNotification {
  readonly category: ActivityNotificationCategory;
  readonly chainId: `eip155:${string}`;
  readonly hash: `0x${string}`;
  readonly title: LocalActivityNotificationTitle;
  readonly body: "Open Activity for details.";
  readonly route: "/activity";
}

export interface ActivityNotificationPorts {
  readonly readPreferences: () => Promise<ActivityNotificationPreferences>;
  readonly readAccountTypes: () => Promise<
    ReadonlyMap<string, "local" | "watch">
  >;
  readonly canPost: () => Promise<boolean>;
  readonly reserve: (
    chainId: `eip155:${string}`,
    hash: `0x${string}`,
    category: ActivityNotificationCategory,
    reservedAtMs: number,
  ) => Promise<boolean>;
  readonly post: (notification: LocalActivityNotification) => Promise<void>;
  readonly isBackground?: () => boolean;
  readonly signal?: AbortSignal;
  readonly nowMs?: () => number;
}

export interface ActivityNotificationCycleResult {
  readonly outcome:
    | "foreground"
    | "disabled"
    | "permission-unavailable"
    | "processed"
    | "unavailable";
  readonly candidates: number;
  readonly reserved: number;
  readonly posted: number;
}

const CHAIN_ID = /^eip155:[1-9][0-9]*$/u;
const HASH = /^0x[0-9a-f]{64}$/u;
const MAX_DATE_MILLISECONDS = 8_640_000_000_000_000;

export function isLocalActivityNotificationData(
  candidate: unknown,
): candidate is Readonly<{
  kind: typeof LOCAL_ACTIVITY_NOTIFICATION_KIND;
  route: "/activity";
}> {
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
    return false;
  }
  const value = candidate as Record<string, unknown>;
  return (
    Object.keys(value).length === 2 &&
    value.kind === LOCAL_ACTIVITY_NOTIFICATION_KIND &&
    value.route === "/activity"
  );
}

export function isRecentActivityTimestamp(
  timestampMs: number,
  nowMs: number,
): boolean {
  if (
    !Number.isSafeInteger(timestampMs) ||
    timestampMs <= 0 ||
    !Number.isSafeInteger(nowMs) ||
    nowMs <= 0
  ) {
    return false;
  }
  const ageMs = nowMs - timestampMs;
  return ageMs >= -60_000 && ageMs <= ACTIVITY_ALERT_MAX_AGE_MS;
}

function emptyResult(
  outcome: Exclude<ActivityNotificationCycleResult["outcome"], "processed">,
): ActivityNotificationCycleResult {
  return Object.freeze({ outcome, candidates: 0, reserved: 0, posted: 0 });
}

function readTime(nowMs: () => number): number {
  const value = nowMs();
  if (
    !Number.isSafeInteger(value) ||
    value <= 0 ||
    value > MAX_DATE_MILLISECONDS
  ) {
    throw new Error("Invalid activity notification clock");
  }
  return value;
}

function titleForCategory(
  category: ActivityNotificationCategory,
): LocalActivityNotificationTitle {
  if (category === "incomingTransfers") return "Incoming transfer received";
  if (category === "watchAddresses") return "Watch account activity";
  return "External account activity";
}

function localTransactionKeys(
  entries: readonly ActivityTimelineEntry[],
): Set<string> {
  const keys = new Set<string>();
  for (const entry of entries) {
    if (
      entry.kind === "walletconnect-request" ||
      entry.kind === "incoming-erc20" ||
      entry.kind === "onchain"
    ) {
      continue;
    }
    if (entry.transactionHash && HASH.test(entry.transactionHash)) {
      keys.add(`${entry.chainId}:${entry.transactionHash.toLowerCase()}`);
    }
  }
  return keys;
}

function classifyEntry(
  entry: ActivityTimelineEntry,
  accountTypes: ReadonlyMap<string, "local" | "watch">,
): ActivityNotificationCategory | undefined {
  if (entry.kind !== "incoming-erc20" && entry.kind !== "onchain") {
    return undefined;
  }
  const accountType = accountTypes.get(entry.accountAddress.toLowerCase());
  if (!accountType) return undefined;
  if (accountType === "watch") return "watchAddresses";
  if (entry.kind === "incoming-erc20") return "incomingTransfers";
  if (entry.action === "Receive" || entry.action === "Receive tokens") {
    return "incomingTransfers";
  }
  return "externalActivity";
}

function extractCandidates(
  snapshot: ActivityTimelineSnapshot,
  preferences: ActivityNotificationPreferences,
  accountTypes: ReadonlyMap<string, "local" | "watch">,
  nowMs: number,
): readonly LocalActivityNotification[] {
  if (
    (snapshot.phase !== "ready" && snapshot.phase !== "stale") ||
    !Array.isArray(snapshot.entries)
  ) {
    return Object.freeze([]);
  }
  const localKeys = localTransactionKeys(snapshot.entries);
  const seen = new Set<string>();
  const results: LocalActivityNotification[] = [];

  for (const entry of snapshot.entries) {
    if (entry.kind !== "incoming-erc20" && entry.kind !== "onchain") continue;
    const category = classifyEntry(entry, accountTypes);
    if (!category) continue;
    const setting = preferences[category];
    if (!setting.enabled || setting.enabledAtMs === null) continue;
    if (entry.createdAt < setting.enabledAtMs) continue;
    if (!isRecentActivityTimestamp(entry.createdAt, nowMs)) continue;
    if (!CHAIN_ID.test(entry.chainId)) continue;
    const normalizedHash = entry.transactionHash.toLowerCase();
    if (!HASH.test(normalizedHash)) continue;
    const txKey = `${entry.chainId}:${normalizedHash}`;
    if (localKeys.has(txKey)) continue;
    const dedupeKey = `${txKey}:${category}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    results.push(
      Object.freeze({
        category,
        chainId: entry.chainId,
        hash: normalizedHash as `0x${string}`,
        title: titleForCategory(category),
        body: "Open Activity for details.",
        route: "/activity",
      }),
    );
    if (results.length >= MAX_ACTIVITY_NOTIFICATIONS_PER_CYCLE) break;
  }

  return Object.freeze(results);
}

/**
 * Converts recent, opted-in incoming, external, and watch-address observations
 * into strictly detail-free local OS alerts. Durable reservation happens before
 * OS scheduling to prevent duplicate or historical catch-up alerts.
 */
export async function processActivityNotificationCycle(
  snapshot: ActivityTimelineSnapshot,
  appState: unknown,
  ports: ActivityNotificationPorts,
): Promise<ActivityNotificationCycleResult> {
  const isBackground = () =>
    appState === "background" &&
    ports.signal?.aborted !== true &&
    (ports.isBackground?.() ?? true);
  if (!isBackground()) return emptyResult("foreground");

  let preferences: ActivityNotificationPreferences;
  try {
    preferences = await ports.readPreferences();
    if (!anyActivityNotificationCategoryEnabled(preferences)) {
      return emptyResult("disabled");
    }
  } catch {
    return emptyResult("unavailable");
  }

  if (!isBackground()) return emptyResult("foreground");

  let nowMs: number;
  let accountTypes: ReadonlyMap<string, "local" | "watch">;
  try {
    nowMs = readTime(ports.nowMs ?? Date.now);
    accountTypes = await ports.readAccountTypes();
  } catch {
    return emptyResult("unavailable");
  }

  const eligible = extractCandidates(
    snapshot,
    preferences,
    accountTypes,
    nowMs,
  );
  if (eligible.length === 0) {
    return Object.freeze({
      outcome: "processed",
      candidates: 0,
      reserved: 0,
      posted: 0,
    });
  }

  if (!isBackground()) return emptyResult("foreground");

  try {
    if (!(await ports.canPost())) {
      return emptyResult("permission-unavailable");
    }
  } catch {
    return emptyResult("unavailable");
  }

  let reserved = 0;
  let posted = 0;
  for (const notification of eligible) {
    if (!isBackground()) break;
    let claimed = false;
    try {
      claimed = await ports.reserve(
        notification.chainId,
        notification.hash,
        notification.category,
        nowMs,
      );
    } catch {
      continue;
    }
    if (!claimed) continue;
    reserved += 1;
    if (!isBackground()) break;
    try {
      await ports.post(notification);
      posted += 1;
    } catch {
      // Reservation stays durable to favor at-most-once delivery.
    }
  }

  return Object.freeze({
    outcome: "processed",
    candidates: eligible.length,
    reserved,
    posted,
  });
}
