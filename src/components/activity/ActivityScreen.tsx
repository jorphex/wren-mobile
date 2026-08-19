import { FlatList, Pressable, StyleSheet, Text, View } from "react-native";

import type { ActivityTimelineSnapshot } from "../../application/activityTimeline";
import { wrenColors, wrenSpace, wrenTextStyles } from "../../design/wren";
import { WrenIcon } from "../WrenIcon";
import { WrenScreen } from "../WrenScreen";
import { WrenStateView } from "../WrenStateView";
import { ActivityTimelineRow } from "./ActivityTimelineList";

export function ActivityScreen({
  snapshot,
  onBack,
  onRefresh,
  refreshing = false,
}: {
  readonly snapshot: ActivityTimelineSnapshot;
  readonly onBack?: () => void;
  readonly onRefresh: () => void;
  readonly refreshing?: boolean;
}) {
  const loading = snapshot.phase === "loading" || refreshing;
  const hasNetworkEvidence = snapshot.entries.some(
    (entry) => entry.freshness === "fresh" || entry.freshness === "stale",
  );
  const hasNotice = snapshot.phase === "stale" || snapshot.truncated;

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
      subtitle="Reviews and outgoing transactions on this device."
      title="Activity"
    >
      <FlatList
        contentContainerStyle={styles.content}
        data={snapshot.entries}
        keyExtractor={(entry) => entry.operationId}
        renderItem={({ item }) => <ActivityTimelineRow entry={item} />}
        ListHeaderComponent={
          hasNotice ? (
            <View style={styles.noticeBlock}>
              {snapshot.phase === "stale" ? (
                <Text accessibilityLiveRegion="polite" style={styles.warning}>
                  Network status is stale. Showing last evidence.
                </Text>
              ) : null}
              {snapshot.truncated ? (
                <Text style={styles.note}>
                  Showing the 250 most recent local entries.
                </Text>
              ) : null}
            </View>
          ) : null
        }
        ListFooterComponent={
          hasNetworkEvidence ? (
            <Text style={styles.evidenceNote}>
              Network statuses come from your configured RPC.
            </Text>
          ) : null
        }
        ListEmptyComponent={
          <EmptyState phase={snapshot.phase} onRefresh={onRefresh} />
        }
        showsVerticalScrollIndicator={false}
      />
    </WrenScreen>
  );
}

function EmptyState({
  phase,
  onRefresh,
}: {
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
        message="Could not validate activity. Nothing changed."
        onAction={onRefresh}
        title="Activity unavailable"
      />
    );
  }
  return (
    <View style={styles.empty}>
      <Text style={styles.emptyTitle}>No activity yet</Text>
      <Text style={styles.emptyMessage}>
        Reviews and outgoing transactions appear here.
      </Text>
    </View>
  );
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
    minHeight: 48,
    width: 48,
  },
  content: {
    flexGrow: 1,
    paddingBottom: wrenSpace[12],
    paddingTop: wrenSpace[4],
  },
  noticeBlock: { gap: wrenSpace[2], paddingBottom: wrenSpace[4] },
  warning: {
    ...wrenTextStyles.small,
    color: wrenColors.warning,
  },
  note: wrenTextStyles.caption,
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
});
