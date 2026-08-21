import { ActivityIndicator, StyleSheet, Text, View } from "react-native";

import { wrenColors, wrenSpace, wrenTextStyles } from "../design/wren";
import { WrenButton } from "./WrenButton";
import { WrenIcon, type WrenIconName } from "./WrenIcon";

export type WrenStateViewProps = Readonly<{
  title: string;
  message: string;
  kind?: "loading" | "empty" | "error" | "offline";
  icon?: WrenIconName;
  actionLabel?: string;
  onAction?: () => void;
}>;

export function WrenStateView({
  actionLabel,
  icon,
  kind = "empty",
  message,
  onAction,
  title,
}: WrenStateViewProps) {
  const alert = kind === "error" || kind === "offline";
  return (
    <View
      accessibilityLiveRegion={kind === "loading" ? "polite" : undefined}
      accessibilityRole={alert ? "alert" : undefined}
      style={styles.root}
    >
      {kind === "loading" ? (
        <ActivityIndicator
          accessibilityElementsHidden
          color={wrenColors.gold}
          size="small"
        />
      ) : null}
      {icon ? (
        <WrenIcon
          accessibilityElementsHidden
          color={alert ? wrenColors.warning : wrenColors.gold}
          name={icon}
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
  title: wrenTextStyles.heading,
  message: {
    ...wrenTextStyles.body,
    color: wrenColors.textTertiary,
    maxWidth: 520,
  },
  action: { marginTop: wrenSpace[2], minWidth: 132 },
});
