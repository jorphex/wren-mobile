import type { ReactNode } from "react";
import type { StyleProp, ViewStyle } from "react-native";
import { Pressable, StyleSheet, Text, View } from "react-native";

import {
  useWrenReducedMotion,
  wrenColors,
  wrenSpace,
  wrenTargets,
  wrenTextStyles,
} from "../design/wren";
import { WrenIcon } from "./WrenIcon";

export type WrenListRowProps = Readonly<{
  title: string;
  subtitle?: string;
  leading?: ReactNode;
  trailing?: ReactNode;
  onPress?: () => void;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  disabled?: boolean;
  showChevron?: boolean;
  divided?: boolean;
  style?: StyleProp<ViewStyle>;
}>;

export function WrenListRow({
  accessibilityHint,
  accessibilityLabel,
  disabled = false,
  divided = true,
  leading,
  onPress,
  showChevron = Boolean(onPress),
  style,
  subtitle,
  title,
  trailing,
}: WrenListRowProps) {
  const reduceMotion = useWrenReducedMotion();
  const body = (
    <>
      {leading ? (
        <View accessibilityElementsHidden style={styles.leading}>
          {leading}
        </View>
      ) : null}
      <View style={styles.copy}>
        <Text style={styles.title}>{title}</Text>
        {subtitle ? <Text style={styles.subtitle}>{subtitle}</Text> : null}
      </View>
      {trailing ? <View style={styles.trailing}>{trailing}</View> : null}
      {showChevron ? (
        <WrenIcon
          accessibilityElementsHidden
          color={wrenColors.textMuted}
          name="chevron-right"
          size={18}
        />
      ) : null}
    </>
  );
  const rowStyle = [styles.row, divided && styles.divided, style];

  if (!onPress) return <View style={rowStyle}>{body}</View>;
  return (
    <Pressable
      accessibilityHint={accessibilityHint}
      accessibilityLabel={
        accessibilityLabel ?? [title, subtitle].filter(Boolean).join(", ")
      }
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        rowStyle,
        pressed && !reduceMotion && styles.pressed,
      ]}
    >
      {body}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    alignItems: "center",
    flexDirection: "row",
    gap: wrenSpace[3],
    minHeight: 64,
    paddingVertical: wrenSpace[3],
  },
  divided: {
    borderBottomColor: wrenColors.borderSubtle,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  leading: {
    alignItems: "center",
    justifyContent: "center",
    minHeight: wrenTargets.action,
    width: 32,
  },
  copy: { flex: 1, gap: wrenSpace[1], minWidth: 0 },
  title: wrenTextStyles.body,
  subtitle: {
    ...wrenTextStyles.small,
    color: wrenColors.textMuted,
  },
  trailing: { alignItems: "flex-end", flexShrink: 1 },
  pressed: {
    backgroundColor: wrenColors.hover,
    transform: [{ translateX: 1 }],
  },
});
