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
  wrenFonts,
  wrenSpace,
  wrenTargets,
  wrenTextStyles,
} from "../../design/wren";
import { WrenButton } from "../WrenButton";
import { WrenInput } from "../WrenInput";
import { WrenNotice } from "../WrenNotice";
import { WrenFilmFrame } from "../WrenSurface";
import { WrenScreen } from "../WrenScreen";
import { WrenSelectionGroup, WrenSelectionOption } from "../WrenSelection";
import { WrenStateView } from "../WrenStateView";
import { ActivityTimelineRow } from "./ActivityTimelineList";
import { activityNetworkLabel } from "./activityNetworkPresentation";

const NO_ARCHIVED_ACTIVITY: ReadonlySet<string> = new Set();

export function ActivityScreen({
  snapshot,
  onBack,
  onClear,
  onOpen,
  onRefresh,
  notice,
  refreshing = false,
  valuesHidden = true,
}: {
  readonly snapshot: ActivityTimelineSnapshot;
  readonly onBack?: () => void;
  readonly onClear?: (
    entries: readonly ActivityTimelineSnapshot["entries"][number][],
    launcher: unknown,
  ) => void;
  readonly onOpen: (operationId: string) => void;
  readonly onRefresh: () => void;
  readonly notice?: Readonly<{
    message: string;
    tone: "error" | "notice";
  }>;
  readonly refreshing?: boolean;
  readonly valuesHidden?: boolean;
}) {
  const clearLauncherRef = useRef<ComponentRef<typeof Pressable>>(null);
  const largeText = useWrenLargeTextLayout();
  const [filters, setFilters] = useState<ActivityListFilters>(
    DEFAULT_ACTIVITY_LIST_FILTERS,
  );
  const entries = useMemo(
    () =>
      filterActivityEntries(snapshot.entries, NO_ARCHIVED_ACTIVITY, filters),
    [filters, snapshot.entries],
  );
  const hasNotice = snapshot.phase === "stale" || snapshot.truncated;
  const canControl = snapshot.phase === "ready" || snapshot.phase === "stale";
  const timelineFillsViewport = entries.length >= (largeText ? 4 : 7);

  return (
    <WrenScreen
      contentStyle={styles.screenContent}
      {...(onBack ? { onBack } : {})}
      presentation={onBack ? "route" : "tab"}
      scroll={false}
      title="Activity"
    >
      <View style={styles.screenStack}>
        <Text accessibilityLiveRegion="polite" style={styles.visuallyHidden}>
          {refreshing ? "Refreshing Activity…" : ""}
        </Text>
        {canControl ? (
          <ActivityControls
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
              <Text accessibilityRole="alert" style={styles.staleStatus}>
                Network data may be stale
              </Text>
            ) : null}
            {snapshot.truncated ? (
              <WrenNotice
                message={`Showing the ${MAX_ACTIVITY_TIMELINE_ENTRIES} most recent local entries.`}
                title="Showing the newest local entries only"
              />
            ) : null}
          </View>
        ) : null}
        <WrenFilmFrame
          contentStyle={
            timelineFillsViewport ? styles.timelineCardContent : undefined
          }
          style={timelineFillsViewport ? styles.timelineCard : undefined}
        >
          <FlatList
            contentContainerStyle={[
              styles.content,
              entries.length === 0 && styles.emptyTimelineContent,
            ]}
            data={entries}
            ItemSeparatorComponent={TimelineSeparator}
            keyExtractor={(entry) => entry.operationId}
            refreshControl={
              <RefreshControl
                colors={[wrenColors.gold]}
                onRefresh={onRefresh}
                progressBackgroundColor={wrenColors.panel}
                refreshing={refreshing}
                tintColor={wrenColors.gold}
              />
            }
            renderItem={({ item: entry }) => (
              <ActivityTimelineRow
                entry={entry}
                valuesHidden={valuesHidden}
                onOpen={onOpen}
              />
            )}
            ListHeaderComponent={
              <Text style={styles.timelineLabel}>Timeline</Text>
            }
            ListFooterComponent={
              snapshot.entries.length > 0 ? (
                <>
                  {onClear && snapshot.entries.some(canClearActivityEntry) ? (
                    <WrenButton
                      accessibilityHint="Opens a review before clearing eligible local records"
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
                onClearFilters={() => setFilters(DEFAULT_ACTIVITY_LIST_FILTERS)}
                phase={snapshot.phase}
                onRefresh={onRefresh}
              />
            }
            showsVerticalScrollIndicator={false}
          />
        </WrenFilmFrame>
      </View>
    </WrenScreen>
  );
}

function TimelineSeparator() {
  return <View style={styles.timelineRowSpacing} />;
}

function EmptyState({
  filtered,
  onClearFilters,
  phase,
  onRefresh,
}: {
  readonly filtered: boolean;
  readonly onClearFilters: () => void;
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
      <WrenStateView
        actionLabel="Clear filters"
        kind="empty"
        message="No local activity matches these filters."
        onAction={onClearFilters}
        title="No matching activity"
      />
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
  entries,
  filters,
  onChange,
}: Readonly<{
  entries: ActivityTimelineSnapshot["entries"];
  filters: ActivityListFilters;
  onChange: (next: ActivityListFilters) => void;
}>) {
  const [expanded, setExpanded] = useState(false);
  const visibleEntries = entries;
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
  useEffect(() => {
    const next = normalizeActivityListFilters(
      filters,
      entries,
      NO_ARCHIVED_ACTIVITY,
    );
    if (next !== filters) onChange(next);
  }, [entries, filters, onChange]);

  if (entries.length === 0) return null;

  const filtersActive =
    filters.query.length > 0 ||
    filters.status !== "all" ||
    filters.kind !== "all" ||
    filters.chainId !== "all";

  return (
    <View style={styles.controls}>
      <WrenButton
        label={
          expanded
            ? "Hide filters"
            : filtersActive
              ? "Filters active"
              : "Filter activity"
        }
        onPress={() => setExpanded((current) => !current)}
        style={styles.filterToggle}
        variant="secondary"
      />
      {expanded ? (
        <View style={styles.filterPanel}>
          {visibleEntries.length > 1 ? (
            <WrenInput
              autoCapitalize="none"
              autoCorrect={false}
              label="Search"
              maxLength={160}
              onChangeText={(query) => onChange({ ...filters, query })}
              placeholder="Address or transaction hash"
              returnKeyType="search"
              valueRole="technical"
              value={filters.query}
            />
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
                  (chainId) =>
                    [chainId, activityNetworkLabel(chainId)] as const,
                ),
              ]}
              selected={filters.chainId}
            />
          ) : null}
        </View>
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
  screenStack: { flex: 1, gap: wrenSpace[3] },
  timelineCard: { flex: 1 },
  timelineCardContent: { flex: 1 },
  timelineLabel: {
    color: wrenColors.textMuted,
    fontFamily: wrenFonts.uiSemibold,
    fontSize: 12,
    letterSpacing: 1.4,
    lineHeight: 16,
    textTransform: "uppercase",
    paddingHorizontal: wrenSpace[3],
    paddingBottom: wrenSpace[2],
  },
  content: {
    flexGrow: 1,
    paddingBottom: wrenSpace[12],
    paddingTop: wrenSpace[4],
  },
  emptyTimelineContent: {
    flexGrow: 0,
    paddingBottom: wrenSpace[4],
  },
  noticeBlock: { gap: wrenSpace[3], paddingBottom: wrenSpace[4] },
  timelineRowSpacing: {
    borderTopColor: wrenColors.separator,
    borderTopWidth: 1,
  },
  controls: { gap: wrenSpace[3], paddingBottom: wrenSpace[4] },
  filterToggle: { alignSelf: "flex-start", minWidth: 148 },
  filterPanel: { gap: wrenSpace[3] },
  staleStatus: {
    ...wrenTextStyles.small,
    color: wrenColors.warning,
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
  filter: {
    flexBasis: 88,
    flexGrow: 1,
    minHeight: wrenTargets.action,
    minWidth: 80,
  },
  filterStacked: { flexBasis: "100%", minWidth: 0 },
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
