import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentRef,
  type ReactNode,
} from "react";
import {
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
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
  wrenPressedBevels,
  wrenRadii,
  wrenSelectionInset,
  wrenShadows,
  wrenSpace,
  wrenTactileBevels,
  wrenTextStyles,
} from "../../design/wren";
import { WrenButton } from "../WrenButton";
import { WrenEmptyState } from "../WrenEmptyState";
import { WrenHeaderAction } from "../WrenHeaderAction";
import { WrenIcon } from "../WrenIcon";
import { WrenInput } from "../WrenInput";
import { WrenListSection } from "../WrenLedger";
import { WrenListRow } from "../WrenListRow";
import { WrenNotice } from "../WrenNotice";
import { WrenFilmFrame } from "../WrenSurface";
import { WrenScreen } from "../WrenScreen";
import { WrenSheet } from "../WrenSheet";
import { WrenStateView } from "../WrenStateView";
import { ActivityTimelineRow } from "./ActivityTimelineList";
import { activityNetworkLabel } from "./activityNetworkPresentation";
import { compactAddress } from "../../design/addressPresentation";

const NO_ARCHIVED_ACTIVITY: ReadonlySet<string> = new Set();

const emptyActivityImage =
  require("../../../assets/ui/wren-empty-requests-v2.png") as number;

export function ActivityScreen({
  accountScope,
  snapshot,
  onBack,
  onClear,
  onOpen,
  onRefresh,
  notice,
  refreshing = false,
  valuesHidden = true,
  networkHistory = [],
  historySearch,
  onOpenNetworkHistory,
  incomingUnavailable = false,
}: {
  readonly accountScope?: Readonly<{ label: string; address: string }>;
  readonly historySearch?: ReactNode;
  readonly networkHistory?: readonly { label: string; url: string }[];
  readonly onOpenNetworkHistory?: (url: string) => void;
  readonly incomingUnavailable?: boolean;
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
  const historyLauncherRef = useRef<ComponentRef<typeof Pressable>>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [showCanceledReviews, setShowCanceledReviews] = useState(false);
  const sourceEntries = useMemo(
    () =>
      snapshot.entries.filter((entry) =>
        showCanceledReviews
          ? entry.status === "interrupted"
          : entry.status !== "interrupted",
      ),
    [snapshot.entries, showCanceledReviews],
  );
  const largeText = useWrenLargeTextLayout();
  const [filters, setFilters] = useState<ActivityListFilters>(
    DEFAULT_ACTIVITY_LIST_FILTERS,
  );
  const entries = useMemo(
    () => filterActivityEntries(sourceEntries, NO_ARCHIVED_ACTIVITY, filters),
    [filters, sourceEntries],
  );
  const hasNotice = snapshot.phase === "stale" || snapshot.truncated;
  const canControl = snapshot.phase === "ready" || snapshot.phase === "stale";
  const timelineFillsViewport = entries.length >= (largeText ? 4 : 7);

  return (
    <>
      <WrenScreen
        contentStyle={styles.screenContent}
        {...(onBack ? { onBack } : {})}
        presentation={onBack ? "route" : "tab"}
        scroll={false}
        title="Activity"
        {...(accountScope
          ? {
              subtitle: `${accountScope.label} · ${compactAddress(accountScope.address)}`,
            }
          : {})}
      >
        <View style={styles.screenStack}>
          <Text accessibilityLiveRegion="polite" style={styles.visuallyHidden}>
            {refreshing ? "Refreshing Activity…" : ""}
          </Text>
          {canControl ? (
            <ActivityControls
              entries={sourceEntries}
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
                  Status may be out of date
                </Text>
              ) : null}
              {snapshot.truncated ? (
                <WrenNotice
                  message={`Only the ${MAX_ACTIVITY_TIMELINE_ENTRIES} most recent entries on this device are shown.`}
                  title="Showing recent activity"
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
                <View>
                  <View style={styles.timelineHeading}>
                    <Text style={styles.timelineLabel}>
                      {showCanceledReviews
                        ? "Canceled reviews"
                        : "Activity history"}
                    </Text>
                    {showCanceledReviews ||
                    snapshot.entries.some(
                      (entry) => entry.status === "interrupted",
                    ) ? (
                      <WrenHeaderAction
                        accessibilityLabel={
                          showCanceledReviews
                            ? "Back to transfers"
                            : "Canceled reviews"
                        }
                        label={showCanceledReviews ? "Back" : "Reviews"}
                        onPress={() => {
                          setShowCanceledReviews((value) => !value);
                          setFilters(DEFAULT_ACTIVITY_LIST_FILTERS);
                        }}
                      />
                    ) : null}
                    <WrenHeaderAction
                      ref={historyLauncherRef}
                      accessibilityLabel="Search network history and view explorers"
                      label="History"
                      onPress={() => setHistoryOpen(true)}
                    />
                  </View>
                  {incomingUnavailable && !showCanceledReviews ? (
                    <Text
                      accessibilityLiveRegion="polite"
                      style={[styles.staleStatus, styles.coverageStatus]}
                    >
                      Token receipts could not all be refreshed
                    </Text>
                  ) : null}
                </View>
              }
              ListFooterComponent={
                onClear && sourceEntries.some(canClearActivityEntry) ? (
                  <View style={styles.clearFooter}>
                    <WrenButton
                      accessibilityHint="Opens a review before clearing completed history"
                      accessibilityLabel="Clear Activity history"
                      label="Clear history"
                      onPress={() =>
                        onClear(
                          sourceEntries.filter(canClearActivityEntry),
                          clearLauncherRef.current,
                        )
                      }
                      ref={clearLauncherRef}
                      style={styles.clear}
                      variant="danger-text"
                    />
                  </View>
                ) : null
              }
              ListEmptyComponent={
                <View style={styles.emptyStateInset}>
                  <EmptyState
                    filtered={entries.length === 0 && sourceEntries.length > 0}
                    onClearFilters={() =>
                      setFilters(DEFAULT_ACTIVITY_LIST_FILTERS)
                    }
                    phase={snapshot.phase}
                    onRefresh={onRefresh}
                  />
                </View>
              }
              showsVerticalScrollIndicator={false}
            />
          </WrenFilmFrame>
        </View>
      </WrenScreen>
      <WrenSheet
        title="Network history"
        visible={historyOpen}
        onClose={() => setHistoryOpen(false)}
        restoreFocusRef={historyLauncherRef}
      >
        <Text style={wrenTextStyles.body}>
          Search the selected network for direct transactions and token events
          involving this account. The explorer may have more history.
        </Text>
        {historySearch}
        {incomingUnavailable ? (
          <WrenNotice
            title="Token receipts unavailable"
            message="Some networks could not be checked. Local records remain available; use the explorer for current network history."
            tone="warning"
          />
        ) : null}
        <WrenListSection title="Account network history">
          {networkHistory.map((item) => (
            <WrenListRow
              key={item.url}
              title={item.label}
              subtitle="Opens this account in the network explorer"
              onPress={() => onOpenNetworkHistory?.(item.url)}
            />
          ))}
          {networkHistory.length === 0 ? (
            <Text style={wrenTextStyles.body}>
              No configured explorer is available for this account.
            </Text>
          ) : null}
        </WrenListSection>
      </WrenSheet>
    </>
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
        message="No activity matches these filters."
        onAction={onClearFilters}
        title="No matching activity"
      />
    );
  }
  return (
    <WrenEmptyState
      image={emptyActivityImage}
      message="Sent transactions, connection requests, and recent token transfers appear here."
      title="No activity yet"
    />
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
  const largeText = useWrenLargeTextLayout();
  const [activeFilter, setActiveFilter] = useState<
    "kind" | "chainId" | "status" | undefined
  >();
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

  const kindOptions: readonly (readonly [string, string])[] = [
    ["all", "All"],
    ...kinds.map((kind) => [kind, kindLabel(kind)] as const),
  ];
  const chainOptions: readonly (readonly [string, string])[] = [
    ["all", "All"],
    ...chains.map(
      (chainId) => [chainId, activityNetworkLabel(chainId)] as const,
    ),
  ];
  const statusOptions: readonly (readonly [string, string])[] = [
    ["all", "All"],
    ...statusChoices.map((status) => [status, statusLabel(status)] as const),
  ];
  const activeOptions =
    activeFilter === "kind"
      ? kindOptions
      : activeFilter === "chainId"
        ? chainOptions
        : statusOptions;
  const activeValue =
    activeFilter === "kind"
      ? filters.kind
      : activeFilter === "chainId"
        ? filters.chainId
        : filters.status;
  const activeTitle =
    activeFilter === "kind"
      ? "Activity type"
      : activeFilter === "chainId"
        ? "Activity network"
        : "Activity status";
  const chooseFilter = (value: string) => {
    if (activeFilter === "kind") {
      onChange({ ...filters, kind: value as ActivityListFilters["kind"] });
    } else if (activeFilter === "chainId") {
      onChange({
        ...filters,
        chainId: value as ActivityListFilters["chainId"],
      });
    } else if (activeFilter === "status") {
      onChange({
        ...filters,
        status: value as ActivityListFilters["status"],
      });
    }
    setActiveFilter(undefined);
  };

  return (
    <>
      <View style={styles.controls}>
        <WrenInput
          autoCapitalize="none"
          autoCorrect={false}
          label="Search"
          labelVisible={false}
          maxLength={160}
          onChangeText={(query) => onChange({ ...filters, query })}
          placeholder="Search activity"
          leadingIcon="search"
          returnKeyType="search"
          valueRole="technical"
          value={filters.query}
        />
        <View
          style={[styles.filterBar, largeText && styles.filterBarLargeText]}
        >
          <FilterControl
            active={filters.kind !== "all"}
            largeText={largeText}
            label={`Type · ${kindLabel(filters.kind)}`}
            onPress={() => setActiveFilter("kind")}
          />
          <FilterControl
            active={filters.chainId !== "all"}
            largeText={largeText}
            label={`Network · ${
              filters.chainId === "all"
                ? "All"
                : activityNetworkLabel(filters.chainId)
            }`}
            onPress={() => setActiveFilter("chainId")}
          />
          <FilterControl
            active={filters.status !== "all"}
            largeText={largeText}
            wide={largeText}
            label={`Status · ${
              filters.status === "all" ? "All" : statusLabel(filters.status)
            }`}
            onPress={() => setActiveFilter("status")}
          />
        </View>
      </View>
      <WrenSheet
        onClose={() => setActiveFilter(undefined)}
        title={activeTitle}
        visible={activeFilter !== undefined}
      >
        <WrenListSection>
          {activeOptions.map(([value, label]) => (
            <WrenListRow
              accessibilityRole="radio"
              key={value}
              onPress={() => chooseFilter(value)}
              selected={value === activeValue}
              showChevron={false}
              title={label}
            />
          ))}
        </WrenListSection>
      </WrenSheet>
    </>
  );
}

function FilterControl({
  active,
  largeText = false,
  label,
  onPress,
  wide = false,
}: Readonly<{
  active: boolean;
  largeText?: boolean;
  label: string;
  onPress: () => void;
  wide?: boolean;
}>) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      hitSlop={4}
      onPress={onPress}
      style={({ pressed }) => [
        styles.filterControl,
        largeText && styles.filterControlLargeText,
        wide && styles.filterControlWide,
        active && styles.filterControlActive,
        pressed && styles.filterControlPressed,
      ]}
    >
      <Text style={styles.filterControlLabel}>{label}</Text>
      <WrenIcon color={wrenColors.textMuted} name="chevron-down" size={13} />
    </Pressable>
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
  if (kind === "contract-call" || kind === "contract-deployment")
    return "Calls";
  if (kind === "earn-workflow-step") return "Earn";
  if (kind === "eip7702-revocation") return "Delegation";
  if (kind === "walletconnect-request") return "App activity";
  if (kind === "incoming-erc20") return "Received tokens";
  if (kind === "onchain") return "Outside Wren";
  return "All";
}

const styles = StyleSheet.create({
  screenContent: { flex: 1 },
  screenStack: { flex: 1, gap: wrenSpace[3] },
  timelineCard: { flex: 1 },
  timelineCardContent: { flex: 1 },
  timelineHeading: {
    alignItems: "center",
    flexDirection: "row",
    gap: wrenSpace[2],
    paddingHorizontal: wrenSpace[3],
  },
  coverageStatus: {
    paddingHorizontal: wrenSpace[3],
    paddingBottom: wrenSpace[2],
  },
  timelineLabel: {
    flex: 1,
    color: wrenColors.textSecondary,
    fontFamily: wrenFonts.uiHeadingSemibold,
    fontSize: 14,
    letterSpacing: 0.1,
    lineHeight: 20,
  },
  content: {
    flexGrow: 1,
    paddingBottom: wrenSpace[3],
    paddingTop: wrenSpace[4],
  },
  emptyTimelineContent: {
    flexGrow: 0,
    paddingBottom: wrenSpace[4],
  },
  emptyStateInset: { paddingHorizontal: wrenSpace[3] },
  noticeBlock: { gap: wrenSpace[3], paddingBottom: wrenSpace[4] },
  timelineRowSpacing: {
    borderTopColor: wrenColors.separator,
    borderTopWidth: 1,
  },
  controls: { gap: wrenSpace[2] },
  filterBar: {
    flexDirection: "row",
    gap: wrenSpace[2],
  },
  filterBarLargeText: { flexWrap: "wrap" },
  filterControl: {
    ...wrenShadows.control,
    ...wrenTactileBevels.neutral,
    alignItems: "center",
    borderRadius: wrenRadii.chip,
    flex: 1,
    flexDirection: "row",
    gap: wrenSpace[1],
    justifyContent: "center",
    minHeight: 40,
    minWidth: 0,
    paddingHorizontal: wrenSpace[2],
  },
  filterControlLargeText: { flexBasis: "46%" },
  filterControlWide: { flexBasis: "100%" },
  filterControlActive: { ...wrenSelectionInset },
  filterControlPressed: {
    ...wrenPressedBevels.neutral,
    backgroundColor: wrenColors.active,
    elevation: 0,
  },
  filterControlLabel: {
    ...wrenTextStyles.small,
    color: wrenColors.textSecondary,
    flexShrink: 1,
  },
  staleStatus: {
    ...wrenTextStyles.small,
    color: wrenColors.warning,
  },
  empty: {
    gap: wrenSpace[1],
    minHeight: 96,
    paddingVertical: wrenSpace[6],
  },
  emptyTitle: {
    ...wrenTextStyles.heading,
  },
  emptyMessage: {
    ...wrenTextStyles.small,
    color: wrenColors.textTertiary,
    maxWidth: 360,
  },
  clearFooter: {
    paddingHorizontal: wrenSpace[3],
    paddingTop: wrenSpace[2],
  },
  clear: { alignSelf: "flex-end", maxWidth: "100%" },
  visuallyHidden: {
    height: 1,
    opacity: 0,
    overflow: "hidden",
    position: "absolute",
    width: 1,
  },
});
