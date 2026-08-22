import type { PropsWithChildren } from "react";
import type { StyleProp, ViewStyle } from "react-native";
import { Pressable, StyleSheet, Text, View } from "react-native";

import {
  wrenColors,
  wrenSpace,
  wrenTargets,
  wrenTextStyles,
} from "../design/wren";

export type WrenSelectionOptionProps = PropsWithChildren<{
  readonly label: string;
  readonly selected: boolean;
  readonly onPress: () => void;
  readonly accessibilityHint?: string;
  readonly accessibilityLabel?: string;
  readonly disabled?: boolean;
  /** Dense selections for filters and short, reversible choices. */
  readonly compact?: boolean;
  readonly style?: StyleProp<ViewStyle>;
  readonly testID?: string;
}>;

/**
 * Flat native selection control shared by mutually-exclusive choices.
 * The selected surface and leading rail communicate state without an approval
 * mark or a pill-shaped mini-card.
 */
export function WrenSelectionOption({
  accessibilityHint,
  accessibilityLabel,
  children,
  compact = false,
  disabled = false,
  label,
  onPress,
  selected,
  style,
  testID,
}: WrenSelectionOptionProps) {
  return (
    <Pressable
      accessibilityHint={accessibilityHint}
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityRole="radio"
      accessibilityState={{ checked: selected, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.option,
        compact && styles.optionCompact,
        selected && styles.optionSelected,
        disabled && styles.disabled,
        pressed && !disabled && styles.pressed,
        style,
      ]}
      testID={testID}
    >
      {selected ? (
        <View accessibilityElementsHidden style={styles.selectedRail} />
      ) : null}
      <View style={[styles.copy, children === undefined && styles.labelCopy]}>
        {children ?? (
          <Text style={[styles.label, selected && styles.labelSelected]}>
            {label}
          </Text>
        )}
      </View>
    </Pressable>
  );
}

export type WrenSelectionGroupProps = PropsWithChildren<{
  readonly style?: StyleProp<ViewStyle>;
}>;

export function WrenSelectionGroup({
  children,
  style,
}: WrenSelectionGroupProps) {
  return (
    <View accessibilityRole="radiogroup" style={style}>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  option: {
    alignItems: "center",
    backgroundColor: "transparent",
    borderBottomColor: wrenColors.borderSubtle,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderRadius: 0,
    flexDirection: "row",
    gap: wrenSpace[2],
    justifyContent: "space-between",
    minHeight: wrenTargets.action,
    paddingHorizontal: wrenSpace[3],
    paddingVertical: wrenSpace[2],
  },
  optionCompact: {
    minHeight: wrenTargets.action,
    paddingHorizontal: wrenSpace[2],
    paddingVertical: wrenSpace[1],
  },
  optionSelected: {
    backgroundColor: wrenColors.mossSoft,
    borderBottomColor: wrenColors.mossBorder,
  },
  copy: { flex: 1, minWidth: 0 },
  labelCopy: { alignItems: "center" },
  label: {
    ...wrenTextStyles.small,
    color: wrenColors.textSecondary,
    includeFontPadding: false,
    textAlign: "center",
    textAlignVertical: "center",
  },
  labelSelected: { color: wrenColors.textPrimary },
  selectedRail: {
    backgroundColor: wrenColors.moss,
    bottom: wrenSpace[2],
    left: 0,
    position: "absolute",
    top: wrenSpace[2],
    width: 3,
  },
  pressed: { backgroundColor: wrenColors.active },
  disabled: { opacity: 0.5 },
});
