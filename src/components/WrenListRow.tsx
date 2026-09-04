import type { ReactNode } from "react";
import type { AccessibilityRole, StyleProp, ViewStyle } from "react-native";
import { Pressable, StyleSheet, Text, View } from "react-native";

import {
  useWrenLargeTextLayout,
  wrenColors,
  wrenFonts,
  wrenSelectedSurface,
  wrenSpace,
  wrenTargets,
  wrenTextStyles,
} from "../design/wren";
import { WrenIcon } from "./WrenIcon";
import { WrenIconWell } from "./WrenSurface";

export type WrenListRowProps = Readonly<{
  title: string;
  subtitle?: string;
  leading?: ReactNode;
  /** Perch navigation icons stay flat; asset/account marks may use a quiet chip. */
  leadingTreatment?: "flat" | "well";
  trailing?: ReactNode;
  onPress?: () => void;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  accessibilityRole?: AccessibilityRole;
  disabled?: boolean;
  selected?: boolean;
  showChevron?: boolean;
  style?: StyleProp<ViewStyle>;
}>;

export function WrenListRow({
  accessibilityHint,
  accessibilityLabel,
  accessibilityRole = "button",
  disabled = false,
  leading,
  leadingTreatment = "well",
  onPress,
  selected = false,
  showChevron = Boolean(onPress),
  style,
  subtitle,
  title,
  trailing,
}: WrenListRowProps) {
  const largeText = useWrenLargeTextLayout();
  const body = (
    <>
      {leading ? (
        <View accessibilityElementsHidden style={styles.leading}>
          {leadingTreatment === "well" ? (
            <WrenIconWell>{leading}</WrenIconWell>
          ) : (
            leading
          )}
        </View>
      ) : null}
      <View style={styles.copy}>
        <Text style={[styles.title, selected && styles.titleSelected]}>
          {title}
        </Text>
        {subtitle ? <Text style={styles.subtitle}>{subtitle}</Text> : null}
      </View>
      {trailing || showChevron ? (
        <View
          style={[
            styles.endSlot,
            largeText && styles.endSlotLargeText,
            largeText && Boolean(leading) && styles.endSlotLargeTextLeading,
            largeText && !trailing && styles.endSlotLargeTextChevronOnly,
          ]}
        >
          {trailing ? <View style={styles.trailing}>{trailing}</View> : null}
          {showChevron ? (
            <WrenIcon
              accessibilityElementsHidden
              color={wrenColors.textMuted}
              name="chevron-right"
              size={18}
            />
          ) : null}
        </View>
      ) : null}
    </>
  );
  const rowStyle = [
    styles.row,
    selected && styles.rowSelected,
    largeText && styles.rowLargeText,
  ];

  if (!onPress) return <View style={[rowStyle, style]}>{body}</View>;
  return (
    <Pressable
      accessibilityHint={accessibilityHint}
      accessibilityLabel={
        accessibilityLabel ?? [title, subtitle].filter(Boolean).join(", ")
      }
      accessibilityRole={accessibilityRole}
      accessibilityState={
        accessibilityRole === "radio"
          ? { checked: selected, disabled }
          : { disabled, selected }
      }
      disabled={disabled}
      onPress={onPress}
      style={style}
    >
      {({ pressed }) => (
        <View
          style={[
            rowStyle,
            disabled && styles.disabled,
            pressed && styles.pressed,
          ]}
        >
          {body}
        </View>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    alignItems: "center",
    flexDirection: "row",
    gap: wrenSpace[3],
    minHeight: 56,
    paddingHorizontal: 0,
    paddingVertical: 6,
    width: "100%",
  },
  rowSelected: { ...wrenSelectedSurface },
  rowLargeText: {
    alignItems: "flex-start",
    flexWrap: "wrap",
    minHeight: 64,
    paddingVertical: wrenSpace[3],
  },
  leading: {
    alignItems: "center",
    justifyContent: "center",
    minHeight: wrenTargets.action,
    width: 34,
  },
  copy: { flex: 1, gap: wrenSpace[1], minWidth: 0 },
  /* Mock row voice: the primary line is semibold (t1 600) with the muted
    secondary below it; the desktop account rows carry the same weight. */
  title: { ...wrenTextStyles.body, fontFamily: wrenFonts.uiSemibold },
  titleSelected: { fontFamily: wrenFonts.uiSemibold },
  subtitle: {
    ...wrenTextStyles.small,
    color: wrenColors.textMuted,
  },
  endSlot: {
    alignItems: "center",
    flexDirection: "row",
    flexShrink: 1,
    gap: wrenSpace[2],
  },
  endSlotLargeText: {
    flexBasis: "100%",
    justifyContent: "space-between",
  },
  endSlotLargeTextLeading: {
    paddingLeft: 46,
  },
  endSlotLargeTextChevronOnly: {
    justifyContent: "flex-end",
  },
  trailing: { alignItems: "flex-end", flexShrink: 1 },
  disabled: { opacity: 0.48 },
  pressed: {
    backgroundColor: wrenColors.hover,
  },
});
