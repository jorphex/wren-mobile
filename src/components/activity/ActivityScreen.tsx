import { useEffect, useMemo, useRef, useState, type ComponentRef } from "react";
import {
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";

import {
  MAX_ACTIVITY_TIMELINE_ENTRIES,
  type ActivityTimelineSnapshot,
} from "../../application/activityTimeline";
import {
  availableActivityStatusChoices,
  canClearActivityEntry,
  DEFAULT_ACTIVITY_LIST_FILTERS,
  filterActivityEntries,
  normalizeActivityListFilters,
  type ActivityListFilters,
} from "../../application/activityListControls";
import {
  useWrenLargeTextLayout,
  wrenColors,
  wrenSpace,
  wrenTargets,
  wrenTextStyles,
} from "../../design/wren";
import { WrenHeaderAction } from "../WrenHeaderAction";
import { WrenButton } from "../WrenButton";
import { WrenInput } from "../WrenInput";
import { WrenNotice } from "../WrenNotice";
import { WrenScreen } from "../WrenScreen";
import { WrenSelectionGroup, WrenSelectionOption } from "../WrenSelection";
import { WrenFilmFrame, WrenSunkenWell } from "../WrenSurface";
import { WrenStateView } from "../WrenStateView";
import { ActivityTimelineRow } from "./ActivityTimelineList";
import { activityNetworkLabel } from "./activityNetworkPresentation";

export function ActivityScreen({
  snapshot,
  onBack,
  onArchive,
  onClear,
  onOpen,
  onRefresh,
  onCheckStatus,
  onRetryIdenticalBytes,
  onSubmitSigned,
  onRestore,
  archivedOperationIds = new Set(),
  checkedUncertain = new Set(),
  recovery,
  notice,
  refreshing = false,
  valuesHidden = true,
}: {
  readonly snapshot: ActivityTimelineSnapshot;
  readonly onBack?: () => void;
  readonly onArchive?: (
    entry: ActivityTimelineSnapshot["entries"][number],
  ) => void;
  readonly onClear?: (
    entries: readonly ActivityTimelineSnapshot["entries"][number][],
    launcher: unknown,
  ) => void;
  readonly onOpen: (operationId: string) => void;
  readonly onRefresh: () => void;
  readonly onCheckStatus?: (operationId: string) => void;
  readonly onRetryIdenticalBytes?: (
    operationId: string,
    launcher: unknown,
  ) => void;
  readonly onSubmitSigned?: (operationId: string) => void;
  readonly onRestore?: (operationId: string) => void;
  readonly archivedOperationIds?: ReadonlySet<string>;
  readonly checkedUncertain?: ReadonlySet<string>;
  readonly recovery?: Readonly<{
    action: "check" | "retry" | "submit";
    operationId: string;
  }>;
  readonly notice?: Readonly<{
    message: string;
    tone: "error" | "notice";
  }>;
  readonly refreshing?: boolean;
  readonly valuesHidden?: boolean;
}) {
  const clearLauncherRef = useRef<ComponentRef<typeof Pressable>>(null);
  const [filters, setFilters] = useState<ActivityListFilters>(
    DEFAULT_ACTIVITY_LIST_FILTERS,
  );
  const entries = useMemo(
    () =>
      filterActivityEntries(snapshot.entries, archivedOperationIds, filters),
    [archivedOperationIds, filters, snapshot.entries],
  );
  const loading =
    snapshot.phase === "loading" || refreshing || recovery !== undefined;
  const hasNetworkEvidence = snapshot.entries.some(
    (entry) => entry.freshness === "fresh" || entry.freshness === "stale",
  );
  const hasNotice = snapshot.phase === "stale" || snapshot.truncated;
  const canControl = snapshot.phase === "ready" || snapshot.phase === "stale";

  return (
    <WrenScreen
      contentStyle={styles.screenContent}
      headerAction={
        <WrenHeaderAction
          accessibilityLabel="Refresh activity"
          busy={loading}
          disabled={loading}
          icon="refresh"
          onPress={onRefresh}
        />
      }
      {...(onBack ? { onBack } : {})}
      presentation={onBack ? "route" : "tab"}
      scroll={false}
      title="Activity"
    >
      <FlatList
        contentContainerStyle={styles.content}
        data={entries.length > 0 ? [entries] : []}
        keyExtractor={() => "activity-timeline"}
        refreshControl={
          <RefreshControl
            colors={[wrenColors.gold]}
            onRefresh={onRefresh}
            progressBackgroundColor={wrenColors.panel}
            refreshing={refreshing}
            tintColor={wrenColors.gold}
          />
        }
        renderItem={({ item: activityEntries }) => (
          <WrenFilmFrame seed={1}>
            <WrenSunkenWell>
              {activityEntries.map((entry, index) => (
                <View
                  key={entry.operationId}
                  style={index > 0 ? styles.timelineRowSeparated : undefined}
                >
                  <ActivityTimelineRow
                    archived={archivedOperationIds.has(entry.operationId)}
                    checkedAfterReconciliation={checkedUncertain.has(
                      entry.operationId,
                    )}
                    entry={entry}
                    valuesHidden={valuesHidden}
                    onOpen={onOpen}
                    recoveryDisabled={recovery !== undefined}
                    {...(onArchive ? { onArchive } : {})}
                    {...(onCheckStatus ? { onCheckStatus } : {})}
                    {...(onRetryIdenticalBytes
                      ? { onRetryIdenticalBytes }
                      : {})}
                    {...(onRestore ? { onRestore } : {})}
                    {...(onSubmitSigned ? { onSubmitSigned } : {})}
                    {...(recovery?.operationId === entry.operationId
                      ? { recoveryAction: recovery.action }
                      : {})}
                  />
                </View>
              ))}
            </WrenSunkenWell>
          </WrenFilmFrame>
        )}
        ListHeaderComponent={
          <View>
            <Text
              accessibilityLiveRegion="polite"
              style={styles.visuallyHidden}
            >
              {refreshing ? "Refreshing Activity…" : ""}
            </Text>
            {canControl ? (
              <ActivityControls
                archivedOperationIds={archivedOperationIds}
                entries={snapshot.entries}
                filters={filters}
                onChange={setFilters}
              />
            ) : null}
            {hasNotice || notice ? (
              <View style={styles.noticeBlock}>
                {notice ? (
                  <WrenNotice
                    message={notice.message}
                    title={
                      notice.tone === "error"
                        ? "Activity did not change"
                        : "Activity updated"
                    }
                    tone={notice.tone === "error" ? "danger" : "success"}
                  />
                ) : null}
                {snapshot.phase === "stale" ? (
                  <WrenNotice
                    message="Showing the last configured-network result. Local records remain available."
                    title="Network status is stale"
                    tone="warning"
                  />
                ) : null}
                {snapshot.truncated ? (
                  <WrenNotice
                    message={`Showing the ${MAX_ACTIVITY_TIMELINE_ENTRIES} most recent local entries.`}
                    title="Showing the newest local entries only"
                  />
                ) : null}
              </View>
            ) : null}
          </View>
        }
        ListFooterComponent={
          snapshot.entries.length > 0 ? (
            <>
              <Text style={styles.evidenceNote}>
                Shows local records and recent token transfers.
                {hasNetworkEvidence
                  ? " Network data may be incomplete; this is not a full history."
                  : " This is not a full history."}
              </Text>
              {onClear && snapshot.entries.some(canClearActivityEntry) ? (
                <WrenButton
                  accessibilityHint="Removes eligible recent records, all settled connected-app and incoming-token presentation records, and saved recent recipients. Older transaction records not shown stay on this device."
                  accessibilityLabel="Clear recent Activity records"
                  label="Clear recent records"
                  onPress={() =>
                    onClear(
                      snapshot.entries.filter(canClearActivityEntry),
                      clearLauncherRef.current,
                    )
                  }
                  ref={clearLauncherRef}
                  style={styles.clear}
                  variant="danger"
                />
              ) : null}
            </>
          ) : null
        }
        ListEmptyComponent={
          <EmptyState
            filtered={entries.length === 0 && snapshot.entries.length > 0}
            phase={snapshot.phase}
            onRefresh={onRefresh}
          />
        }
        showsVerticalScrollIndicator={false}
      />
    </WrenScreen>
  );
}

function EmptyState({
  filtered,
  phase,
  onRefresh,
}: {
  readonly filtered: boolean;
  readonly phase: ActivityTimelineSnapshot["phase"];
  readonly onRefresh: () => void;
}) {
  if (phase === "loading") {
    return (
      <WrenStateView
        icon="activity"
        kind="loading"
        message="Checking local history and network status."
        title="Checking activity…"
      />
    );
  }
  if (phase === "private") {
    return (
      <WrenStateView
        icon="activity"
        message="Activity is hidden while Wren is inactive."
        title="Activity hidden"
      />
    );
  }
  if (phase === "error") {
    return (
      <WrenStateView
        actionLabel="Try again"
        icon="alert"
        kind="error"
        message="Activity could not refresh. Nothing changed. Try again."
        onAction={onRefresh}
        title="Activity unavailable"
      />
    );
  }
  if (filtered) {
    return (
      <View style={styles.empty}>
        <Text style={styles.emptyTitle}>No matching activity</Text>
        <Text style={styles.emptyMessage}>
          Change the local search or filters to see other entries.
        </Text>
      </View>
    );
  }
  return (
    <View style={styles.empty}>
      <Text style={styles.emptyTitle}>No activity yet</Text>
      <Text style={styles.emptyMessage}>
        Sent transactions, connection requests, and recent token transfers
        appear here.
      </Text>
    </View>
  );
}

function ActivityControls({
  archivedOperationIds,
  entries,
  filters,
  onChange,
}: Readonly<{
  archivedOperationIds: ReadonlySet<string>;
  entries: ActivityTimelineSnapshot["entries"];
  filters: ActivityListFilters;
  onChange: (next: ActivityListFilters) => void;
}>) {
  const visibleEntries = useMemo(
    () =>
      entries.filter(
        (entry) =>
          archivedOperationIds.has(entry.operationId) ===
          (filters.visibility === "archived"),
      ),
    [archivedOperationIds, entries, filters.visibility],
  );
  const chains = useMemo(
    () => [...new Set(visibleEntries.map((entry) => entry.chainId))].sort(),
    [visibleEntries],
  );
  const kinds = useMemo(
    () => [...new Set(visibleEntries.map((entry) => entry.kind))].sort(),
    [visibleEntries],
  );
  const statusChoices = useMemo(
    () => availableActivityStatusChoices(visibleEntries),
    [visibleEntries],
  );
  const archivedCount = useMemo(
    () =>
      entries.filter((entry) => archivedOperationIds.has(entry.operationId))
        .length,
    [archivedOperationIds, entries],
  );

  useEffect(() => {
    const next = normalizeActivityListFilters(
      filters,
      entries,
      archivedOperationIds,
    );
    if (next !== filters) onChange(next);
  }, [archivedOperationIds, entries, filters, onChange]);

  if (entries.length === 0) return null;

  return (
    <View style={styles.controls}>
      {visibleEntries.length > 1 ? (
        <WrenInput
          autoCapitalize="none"
          autoCorrect={false}
          label="Search activity"
          maxLength={160}
          onChangeText={(query) => onChange({ ...filters, query })}
          placeholder="Address or transaction ID (hash)"
          returnKeyType="search"
          valueRole="technical"
          value={filters.query}
        />
      ) : null}
      {archivedCount > 0 ? (
        <Pressable
          accessibilityHint={
            filters.visibility === "archived"
              ? "Shows current Activity records."
              : "Shows locally archived Activity records."
          }
          accessibilityRole="button"
          onPress={() =>
            onChange({
              ...filters,
              visibility:
                filters.visibility === "archived" ? "current" : "archived",
            })
          }
          style={({ pressed }) => [
            styles.archiveControl,
            pressed && styles.pressed,
          ]}
        >
          <Text style={styles.archiveControlText}>
            {filters.visibility === "archived"
              ? "Show current"
              : `Show archived (${archivedCount})`}
          </Text>
        </Pressable>
      ) : null}
      {statusChoices.length > 1 ? (
        <FilterRow
          label="Status"
          onSelect={(status) => onChange({ ...filters, status })}
          options={[
            ["all", "All"],
            ...statusChoices.map(
              (status) => [status, statusLabel(status)] as const,
            ),
          ]}
          selected={filters.status}
        />
      ) : null}
      {kinds.length > 1 ? (
        <FilterRow
          label="Type"
          onSelect={(kind) => onChange({ ...filters, kind })}
          options={[
            ["all", "All"],
            ...kinds.map((kind) => [kind, kindLabel(kind)] as const),
          ]}
          selected={filters.kind}
        />
      ) : null}
      {chains.length > 1 ? (
        <FilterRow
          label="Network"
          onSelect={(chainId) => onChange({ ...filters, chainId })}
          options={[
            ["all", "All"],
            ...chains.map(
              (chainId) => [chainId, activityNetworkLabel(chainId)] as const,
            ),
          ]}
          selected={filters.chainId}
        />
      ) : null}
    </View>
  );
}

function FilterRow<T extends string>({
  label,
  onSelect,
  options,
  selected,
}: Readonly<{
  label: string;
  onSelect: (value: T) => void;
  options: readonly (readonly [T, string])[];
  selected: T;
}>) {
  const largeText = useWrenLargeTextLayout();
  const { width } = useWindowDimensions();
  const stacked = largeText || width < 360;
  const choices = (
    <WrenSunkenWell style={styles.filterWell}>
      <View style={styles.filterOptions}>
        {options.map(([value, text]) => {
          const active = value === selected;
          return (
            <WrenSelectionOption
              compact
              key={value}
              label={text}
              onPress={() => onSelect(value)}
              selected={active}
              style={[styles.filter, stacked && styles.filterStacked]}
            />
          );
        })}
      </View>
    </WrenSunkenWell>
  );
  return (
    <WrenSelectionGroup
      style={[styles.filterLine, stacked && styles.filterLineStacked]}
    >
      <Text style={styles.filterLabel}>{label}</Text>
      {choices}
    </WrenSelectionGroup>
  );
}

function statusLabel(status: Exclude<ActivityListFilters["status"], "all">) {
  if (status === "in-progress") return "In progress";
  if (status === "needs-attention") return "Needs attention";
  return "Complete";
}

function kindLabel(kind: ActivityListFilters["kind"]): string {
  if (kind === "native-transfer") return "Transfers";
  if (kind === "erc20-transfer") return "Tokens";
  if (kind === "contract-call") return "Calls";
  if (kind === "earn-workflow-step") return "Earn";
  if (kind === "eip7702-revocation") return "Delegation";
  if (kind === "walletconnect-request") return "App activity";
  if (kind === "incoming-erc20") return "Received tokens";
  return "All";
}

const styles = StyleSheet.create({
  screenContent: {
    flex: 1,
    gap: 0,
    paddingBottom: 0,
  },
  content: {
    flexGrow: 1,
    paddingBottom: wrenSpace[12],
    paddingTop: wrenSpace[4],
  },
  noticeBlock: { gap: wrenSpace[3], paddingBottom: wrenSpace[4] },
  timelineRowSeparated: {
    borderTopColor: wrenColors.separator,
    borderTopWidth: 1,
  },
  controls: { gap: wrenSpace[3], paddingBottom: wrenSpace[4] },
  archiveControl: {
    alignItems: "center",
    alignSelf: "flex-start",
    justifyContent: "center",
    minHeight: wrenTargets.action,
  },
  archiveControlText: {
    ...wrenTextStyles.small,
    color: wrenColors.gold,
    textDecorationLine: "underline",
  },
  filterLine: {
    alignItems: "stretch",
    gap: wrenSpace[1],
  },
  filterLineStacked: { alignItems: "stretch" },
  filterLabel: {
    ...wrenTextStyles.caption,
    color: wrenColors.textMuted,
    paddingBottom: wrenSpace[1],
  },
  filterOptions: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: wrenSpace[1],
  },
  filterWell: { padding: wrenSpace[1] },
  filter: {
    flexBasis: 88,
    flexGrow: 1,
    minHeight: wrenTargets.action,
    minWidth: 80,
  },
  filterStacked: { flexBasis: "100%", minWidth: 0 },
  evidenceNote: {
    ...wrenTextStyles.caption,
    color: wrenColors.textMuted,
    paddingTop: wrenSpace[4],
  },
  empty: {
    gap: wrenSpace[1],
    minHeight: 96,
    paddingVertical: wrenSpace[6],
  },
  emptyTitle: {
    ...wrenTextStyles.body,
    fontFamily: wrenTextStyles.heading.fontFamily,
  },
  emptyMessage: {
    ...wrenTextStyles.small,
    color: wrenColors.textTertiary,
    maxWidth: 360,
  },
  pressed: { opacity: 0.62 },
  clear: {
    alignSelf: "stretch",
    marginTop: wrenSpace[6],
  },
  visuallyHidden: {
    height: 1,
    opacity: 0,
    overflow: "hidden",
    position: "absolute",
    width: 1,
  },
});
