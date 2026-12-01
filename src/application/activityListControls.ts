import type {
  ActivityTimelineEntry,
  ActivityTimelineStatus,
} from "./activityTimeline";

export type ActivityListKind = ActivityTimelineEntry["kind"] | "all";
export type ActivityListStatus =
  "all" | "in-progress" | "complete" | "needs-attention";

export type ActivityListStatusChoice = Exclude<ActivityListStatus, "all">;

export interface ActivityListFilters {
  readonly kind: ActivityListKind;
  readonly status: ActivityListStatus;
  readonly chainId: "all" | `eip155:${string}`;
  /** Archive is a local visibility state, never a network-history assertion. */
  readonly visibility: "current" | "archived";
  /** Searches identifiers, addresses and recognized action names. */
  readonly query: string;
}

export const DEFAULT_ACTIVITY_LIST_FILTERS: ActivityListFilters = Object.freeze(
  {
    kind: "all",
    status: "all",
    chainId: "all",
    visibility: "current",
    query: "",
  },
);

/**
 * Groups concrete network/local states into the only three useful Activity
 * filters. The screen uses this to avoid rendering a status filter when every
 * visible record belongs to the same group.
 */
export function activityStatusChoice(
  status: ActivityTimelineStatus,
): ActivityListStatusChoice {
  if (status === "signed" || status === "submitted") return "in-progress";
  if (status === "confirmed" || status === "approved") return "complete";
  return "needs-attention";
}

/** Returns only status choices which can change an Activity result. */
export function availableActivityStatusChoices(
  entries: readonly ActivityTimelineEntry[],
): readonly ActivityListStatusChoice[] {
  const present = new Set(
    entries.map((entry) => activityStatusChoice(entry.status)),
  );
  return Object.freeze(
    (["in-progress", "complete", "needs-attention"] as const).filter((choice) =>
      present.has(choice),
    ),
  );
}

/**
 * Removes local selections that no longer have a visible control after an
 * Activity refresh, clear, archive, or restore. This prevents a stale filter
 * from producing an empty list with no way for the user to clear it.
 */
export function normalizeActivityListFilters(
  filters: ActivityListFilters,
  entries: readonly ActivityTimelineEntry[],
  archivedOperationIds: ReadonlySet<string>,
): ActivityListFilters {
  const hasArchivedEntry = entries.some((entry) =>
    archivedOperationIds.has(entry.operationId),
  );
  const effectiveVisibility =
    filters.visibility === "archived" && hasArchivedEntry
      ? "archived"
      : "current";
  const visibleEntries = entries.filter(
    (entry) =>
      archivedOperationIds.has(entry.operationId) ===
      (effectiveVisibility === "archived"),
  );
  const visibleKinds = new Set(visibleEntries.map((entry) => entry.kind));
  const visibleChains = new Set(visibleEntries.map((entry) => entry.chainId));
  const visibleStatusChoices = availableActivityStatusChoices(visibleEntries);
  const next = {
    ...filters,
    chainId:
      filters.chainId === "all" || visibleChains.has(filters.chainId)
        ? filters.chainId
        : "all",
    kind:
      filters.kind === "all" || visibleKinds.has(filters.kind)
        ? filters.kind
        : "all",
    query: visibleEntries.length > 1 ? filters.query : "",
    status:
      filters.status === "all" || visibleStatusChoices.includes(filters.status)
        ? filters.status
        : "all",
    visibility:
      filters.visibility === "archived" && !hasArchivedEntry
        ? "current"
        : filters.visibility,
  } satisfies ActivityListFilters;
  return next.chainId === filters.chainId &&
    next.kind === filters.kind &&
    next.query === filters.query &&
    next.status === filters.status &&
    next.visibility === filters.visibility
    ? filters
    : Object.freeze(next);
}

function statusMatches(
  status: ActivityTimelineStatus,
  filter: ActivityListStatus,
): boolean {
  if (filter === "all") return true;
  return activityStatusChoice(status) === filter;
}

function searchableFields(entry: ActivityTimelineEntry): readonly string[] {
  if (entry.kind === "walletconnect-request") {
    return Object.freeze([
      entry.operationId,
      entry.chainId,
      entry.accountAddress,
    ]);
  }
  if (entry.kind === "onchain") {
    return [
      entry.chainId,
      entry.accountAddress,
      entry.transactionHash,
      entry.from,
      entry.to ?? "",
      entry.action,
      "Outside Wren",
    ];
  }
  if (entry.kind === "incoming-erc20") {
    return Object.freeze([
      entry.operationId,
      entry.chainId,
      entry.accountAddress,
      entry.contractAddress,
      entry.transactionHash,
    ]);
  }
  const recipient =
    entry.kind === "erc20-transfer"
      ? entry.token.recipient
      : entry.kind === "eip7702-revocation"
        ? entry.authority
        : entry.to;
  return Object.freeze([
    entry.operationId,
    entry.chainId,
    entry.from,
    recipient,
    ...(entry.kind === "contract-call" && entry.action ? [entry.action] : []),
    ...(entry.transactionHash === null ? [] : [entry.transactionHash]),
  ]);
}

/** Search the entries already loaded by the timeline. */
export function filterActivityEntries(
  entries: readonly ActivityTimelineEntry[],
  archivedOperationIds: ReadonlySet<string>,
  filters: ActivityListFilters,
): readonly ActivityTimelineEntry[] {
  const query = filters.query.trim().toLowerCase();
  return Object.freeze(
    entries.filter((entry) => {
      const archived = archivedOperationIds.has(entry.operationId);
      if (
        (filters.visibility === "archived" && !archived) ||
        (filters.visibility === "current" && archived)
      ) {
        return false;
      }
      if (filters.kind !== "all" && entry.kind !== filters.kind) return false;
      if (filters.chainId !== "all" && entry.chainId !== filters.chainId) {
        return false;
      }
      if (!statusMatches(entry.status, filters.status)) return false;
      return (
        query.length === 0 ||
        searchableFields(entry).some((field) =>
          field.toLowerCase().includes(query),
        )
      );
    }),
  );
}

/** Only explicitly completed local history may be destructively cleared. */
export function canClearActivityEntry(entry: ActivityTimelineEntry): boolean {
  if (
    entry.kind === "walletconnect-request" ||
    entry.kind === "incoming-erc20" ||
    entry.kind === "onchain"
  ) {
    return true;
  }
  return (
    entry.kind !== "earn-workflow-step" &&
    (entry.status === "interrupted" ||
      entry.status === "confirmed" ||
      entry.status === "failed" ||
      (entry.status === "monitoring-stopped" &&
        entry.networkSubmission === "recorded"))
  );
}
