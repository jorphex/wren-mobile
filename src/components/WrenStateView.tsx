import { ActivityIndicator, StyleSheet, Text, View } from "react-native";

import { wrenColors, wrenSpace, wrenTextStyles } from "../design/wren";
import { WrenButton } from "./WrenButton";
import { WrenIcon, type WrenIconName } from "./WrenIcon";

type WrenStateAction =
  | Readonly<{ actionLabel: string; onAction: () => void }>
  | Readonly<{ actionLabel?: never; onAction?: never }>;

export type WrenStateViewProps = Readonly<{
  title: string;
  message: string;
  /** Pending and uncertain are distinct: neither claims on-chain success. */
  kind?:
    | "loading"
    | "empty"
    | "error"
    | "offline"
    | "pending"
    | "uncertain"
    | "success";
  icon?: WrenIconName;
  /** Removes route-level height reservation when embedded in a sheet. */
  compact?: boolean;
}> &
  WrenStateAction;

export function WrenStateView({
  actionLabel,
  compact = false,
  icon,
  kind = "empty",
  message,
  onAction,
  title,
}: WrenStateViewProps) {
  const alert = kind === "error" || kind === "offline" || kind === "uncertain";
  const stateIcon =
    icon ??
    (kind === "pending" || kind === "loading"
      ? "pending"
      : kind === "success"
        ? "check"
        : kind === "error"
          ? "failed"
          : kind === "uncertain" || kind === "offline"
            ? "alert"
            : undefined);
  const stateColor =
    kind === "success"
      ? wrenColors.success
      : alert || kind === "pending"
        ? wrenColors.warning
        : wrenColors.gold;
  return (
    <View
      accessibilityLiveRegion={kind === "loading" ? "polite" : undefined}
      accessibilityRole={alert ? "alert" : undefined}
      style={[styles.root, compact && styles.compact]}
    >
      {kind === "loading" ? (
        <ActivityIndicator
          accessibilityElementsHidden
          color={wrenColors.gold}
          size="small"
        />
      ) : null}
      {stateIcon ? (
        <WrenIcon
          accessibilityElementsHidden
          color={stateColor}
          name={stateIcon}
          size={28}
        />
      ) : null}
      <Text style={styles.title}>{title}</Text>
      <Text style={styles.message}>{message}</Text>
      {actionLabel && onAction ? (
        <WrenButton
          label={actionLabel}
          onPress={onAction}
          style={styles.action}
          variant="secondary"
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    alignItems: "flex-start",
    gap: wrenSpace[3],
    minHeight: 180,
    paddingVertical: wrenSpace[8],
  },
  compact: { minHeight: 0, paddingVertical: wrenSpace[3] },
  title: wrenTextStyles.heading,
  message: {
    ...wrenTextStyles.body,
    color: wrenColors.textTertiary,
    maxWidth: 520,
  },
  action: { marginTop: wrenSpace[2], minWidth: 132 },
});
