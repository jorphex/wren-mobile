import { useMemo, useRef, useState, type ComponentRef } from "react";
import {
  FlatList,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";

import {
  MAX_ACTIVITY_TIMELINE_ENTRIES,
  type ActivityTimelineSnapshot,
} from "../../application/activityTimeline";
import {
  canClearActivityEntry,
  DEFAULT_ACTIVITY_LIST_FILTERS,
  filterActivityEntries,
  type ActivityListFilters,
} from "../../application/activityListControls";
import {
  useWrenLargeTextLayout,
  wrenColors,
  wrenSpace,
  wrenTargets,
  wrenTextStyles,
} from "../../design/wren";
import { WrenIcon } from "../WrenIcon";
import { WrenInput } from "../WrenInput";
import { WrenNotice } from "../WrenNotice";
import { WrenScreen } from "../WrenScreen";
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
      backgroundMotionSeed={1}
      contentStyle={styles.screenContent}
      headerAction={
        <Pressable
          accessibilityLabel="Refresh activity"
          accessibilityRole="button"
          accessibilityState={{ busy: loading, disabled: loading }}
          disabled={loading}
          hitSlop={8}
          onPress={onRefresh}
          style={({ pressed }) => [
            styles.headerAction,
            pressed && styles.pressed,
          ]}
        >
          <WrenIcon color={wrenColors.gold} name="refresh" size={18} />
        </Pressable>
      }
      {...(onBack ? { onBack } : {})}
      presentation={onBack ? "route" : "tab"}
      scroll={false}
      subtitle="Recent activity, not complete history."
      title="Activity"
    >
      <FlatList
        contentContainerStyle={styles.content}
        data={entries}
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
        renderItem={({ item }) => (
          <ActivityTimelineRow
            archived={archivedOperationIds.has(item.operationId)}
            checkedAfterReconciliation={checkedUncertain.has(item.operationId)}
            entry={item}
            valuesHidden={valuesHidden}
            onOpen={onOpen}
            recoveryDisabled={recovery !== undefined}
            {...(onArchive ? { onArchive } : {})}
            {...(onCheckStatus ? { onCheckStatus } : {})}
            {...(onRetryIdenticalBytes ? { onRetryIdenticalBytes } : {})}
            {...(onRestore ? { onRestore } : {})}
            {...(onSubmitSigned ? { onSubmitSigned } : {})}
            {...(recovery?.operationId === item.operationId
              ? { recoveryAction: recovery.action }
              : {})}
          />
        )}
        ListHeaderComponent={
          <View>
            {refreshing ? (
              <Text accessibilityLiveRegion="polite" style={styles.refreshing}>
                Refreshing Activity…
              </Text>
            ) : null}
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
                  <WrenNotice
                    message="Showing the last observed configured-network result. Local records remain available."
                    title="Network status is stale"
                    tone="warning"
                  />
                ) : null}
                {snapshot.truncated ? (
                  <WrenNotice
                    message={`Showing the ${MAX_ACTIVITY_TIMELINE_ENTRIES} most recent local entries.`}
                    title="Older local entries are not shown"
                  />
                ) : null}
              </View>
            ) : null}
          </View>
        }
        ListFooterComponent={
          <>
            {hasNetworkEvidence ? (
              <Text style={styles.evidenceNote}>
                Network status comes from your configured RPC endpoints and may
                be incomplete.
              </Text>
            ) : null}
            <Text style={styles.evidenceNote}>
              Shows local records and recent token transfers from your
              configured networks. Not a complete history.
            </Text>
            {onClear && snapshot.entries.some(canClearActivityEntry) ? (
              <Pressable
                accessibilityHint="Removes eligible recent records, all settled connected-app and incoming-token presentation records, and saved recent recipients. Older transaction records not shown stay on this device."
                accessibilityLabel="Clear eligible recent Activity records"
                accessibilityRole="button"
                onPress={() =>
                  onClear(
                    snapshot.entries.filter(canClearActivityEntry),
                    clearLauncherRef.current,
                  )
                }
                ref={clearLauncherRef}
                style={({ pressed }) => [
                  styles.clear,
                  pressed && styles.pressed,
                ]}
              >
                <Text style={styles.clearText}>
                  Clear eligible recent records
                </Text>
              </Pressable>
            ) : null}
          </>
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
        message="Could not refresh activity. Nothing changed. Try again."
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
  entries,
  filters,
  onChange,
}: Readonly<{
  entries: ActivityTimelineSnapshot["entries"];
  filters: ActivityListFilters;
  onChange: (next: ActivityListFilters) => void;
}>) {
  const chains = useMemo(
    () => [...new Set(entries.map((entry) => entry.chainId))].sort(),
    [entries],
  );
  const kinds = useMemo(
    () => [...new Set(entries.map((entry) => entry.kind))].sort(),
    [entries],
  );
  return (
    <View style={styles.controls}>
      <WrenInput
        autoCapitalize="none"
        autoCorrect={false}
        label="Search Activity"
        maxLength={160}
        onChangeText={(query) => onChange({ ...filters, query })}
        placeholder="Address or transaction hash"
        returnKeyType="search"
        valueRole="technical"
        value={filters.query}
      />
      <FilterRow
        label="View"
        onSelect={(visibility) => onChange({ ...filters, visibility })}
        options={
          [
            ["current", "Current"],
            ["archived", "Archived"],
          ] as const
        }
        selected={filters.visibility}
      />
      <FilterRow
        label="Status"
        onSelect={(status) => onChange({ ...filters, status })}
        options={
          [
            ["all", "All"],
            ["in-progress", "In progress"],
            ["complete", "Complete"],
            ["needs-attention", "Needs attention"],
          ] as const
        }
        selected={filters.status}
      />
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
  const choices = (
    <View
      style={[styles.filterOptions, largeText && styles.filterOptionsLarge]}
    >
      {options.map(([value, text]) => {
        const active = value === selected;
        return (
          <Pressable
            accessibilityRole="radio"
            accessibilityState={{ checked: active }}
            key={value}
            onPress={() => onSelect(value)}
            style={({ pressed }) => [
              styles.filter,
              active && styles.filterActive,
              pressed && styles.pressed,
            ]}
          >
            <Text
              style={[styles.filterText, active && styles.filterTextActive]}
            >
              {text}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
  return (
    <View accessibilityRole="radiogroup" style={styles.filterLine}>
      <Text style={styles.filterLabel}>{label}</Text>
      {largeText ? (
        choices
      ) : (
        <ScrollView horizontal showsHorizontalScrollIndicator={false}>
          {choices}
        </ScrollView>
      )}
    </View>
  );
}

function kindLabel(kind: ActivityListFilters["kind"]): string {
  if (kind === "native-transfer") return "Transfers";
  if (kind === "erc20-transfer") return "Tokens";
  if (kind === "contract-call") return "Calls";
  if (kind === "earn-workflow-step") return "Earn";
  if (kind === "eip7702-revocation") return "Delegation";
  return "All";
}

const styles = StyleSheet.create({
  screenContent: {
    flex: 1,
    gap: 0,
    paddingBottom: 0,
  },
  headerAction: {
    alignItems: "center",
    justifyContent: "center",
    minHeight: wrenTargets.action,
    width: wrenTargets.action,
  },
  content: {
    flexGrow: 1,
    paddingBottom: wrenSpace[12],
    paddingTop: wrenSpace[4],
  },
  noticeBlock: { gap: wrenSpace[2], paddingBottom: wrenSpace[4] },
  controls: { gap: wrenSpace[2], paddingBottom: wrenSpace[4] },
  filterLine: { alignItems: "flex-start", gap: wrenSpace[1] },
  filterLabel: {
    ...wrenTextStyles.caption,
    color: wrenColors.textMuted,
  },
  filterOptions: {
    flexDirection: "row",
    gap: wrenSpace[2],
    paddingRight: wrenSpace[2],
  },
  filterOptionsLarge: { flexWrap: "wrap", paddingRight: 0 },
  filter: {
    borderColor: wrenColors.border,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    justifyContent: "center",
    minHeight: wrenTargets.action,
    paddingHorizontal: wrenSpace[3],
  },
  filterActive: {
    backgroundColor: wrenColors.gold,
    borderColor: wrenColors.gold,
  },
  filterText: { ...wrenTextStyles.caption, color: wrenColors.textSecondary },
  filterTextActive: { color: wrenColors.walletCanvas },
  refreshing: {
    ...wrenTextStyles.small,
    color: wrenColors.textSecondary,
    paddingBottom: wrenSpace[2],
  },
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
    alignItems: "center",
    alignSelf: "stretch",
    borderColor: wrenColors.danger,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    justifyContent: "center",
    marginTop: wrenSpace[6],
    minHeight: wrenTargets.action,
    paddingHorizontal: wrenSpace[4],
  },
  clearText: { ...wrenTextStyles.small, color: wrenColors.danger },
});
