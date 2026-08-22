import type { PropsWithChildren } from "react";
import type { StyleProp, ViewStyle } from "react-native";
import { Pressable, StyleSheet, Text, View } from "react-native";

import {
  wrenColors,
  wrenRadii,
  wrenSpace,
  wrenTargets,
  wrenTextStyles,
} from "../design/wren";
import { WrenIcon } from "./WrenIcon";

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
 * A neutral check makes the selected state legible without implying security.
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
      hitSlop={compact ? 4 : undefined}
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
      <View
        style={[
          styles.copy,
          compact && styles.copyCompact,
          children === undefined && styles.labelCopy,
          children === undefined && compact && styles.labelCopyCompact,
        ]}
      >
        {children ?? <Text style={styles.label}>{label}</Text>}
      </View>
      <View accessibilityElementsHidden style={styles.indicator}>
        {selected ? (
          <WrenIcon color={wrenColors.moss} name="check" size={16} />
        ) : null}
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
    backgroundColor: wrenColors.inset,
    borderColor: wrenColors.borderStrong,
    borderRadius: wrenRadii.control,
    borderWidth: StyleSheet.hairlineWidth,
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
    borderColor: wrenColors.mossBorder,
  },
  copy: { flex: 1, minWidth: 0, paddingRight: 24 },
  copyCompact: { paddingRight: 20 },
  labelCopy: { alignItems: "center", paddingLeft: 24 },
  labelCopyCompact: { paddingLeft: 20 },
  label: {
    ...wrenTextStyles.small,
    color: wrenColors.textSecondary,
    includeFontPadding: false,
    textAlign: "center",
    textAlignVertical: "center",
  },
  indicator: {
    alignItems: "center",
    justifyContent: "center",
    position: "absolute",
    right: wrenSpace[2],
    width: 16,
  },
  pressed: { backgroundColor: wrenColors.active },
  disabled: { opacity: 0.5 },
});
