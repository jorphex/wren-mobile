import type {
  ActivityTimelineEntry,
  ActivityTimelineStatus,
} from "./activityTimeline";

export type ActivityListKind = ActivityTimelineEntry["kind"] | "all";
export type ActivityListStatus =
  "all" | "in-progress" | "complete" | "needs-attention";

export interface ActivityListFilters {
  readonly kind: ActivityListKind;
  readonly status: ActivityListStatus;
  readonly chainId: "all" | `eip155:${string}`;
  /** Archive is a local visibility state, never a network-history assertion. */
  readonly visibility: "current" | "archived";
  /** Searches only exact durable identifiers and addresses, never rendered copy. */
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

function statusMatches(
  status: ActivityTimelineStatus,
  filter: ActivityListStatus,
): boolean {
  if (filter === "all") return true;
  if (filter === "in-progress") {
    return status === "signed" || status === "submitted";
  }
  if (filter === "complete")
    return status === "confirmed" || status === "approved";
  return (
    status === "uncertain" ||
    status === "failed" ||
    status === "reorged" ||
    status === "monitoring-stopped" ||
    status === "interrupted" ||
    status === "rejected" ||
    status === "unavailable"
  );
}

function searchableFields(entry: ActivityTimelineEntry): readonly string[] {
  if (entry.kind === "walletconnect-request") {
    return Object.freeze([
      entry.operationId,
      entry.chainId,
      entry.accountAddress,
    ]);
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
    ...(entry.transactionHash === null ? [] : [entry.transactionHash]),
  ]);
}

/**
 * A deliberately small local-only filter. Query matching is constrained to
 * exact persisted identifier/address fields so user-entered text is never
 * matched against descriptive network copy or RPC-derived content.
 */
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
    entry.kind === "incoming-erc20"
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
