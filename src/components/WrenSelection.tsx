import { useEffect, useState, type PropsWithChildren } from "react";
import type { StyleProp, ViewStyle } from "react-native";
import { Animated, Pressable, StyleSheet, Text, View } from "react-native";

import {
  useWrenReducedMotion,
  wrenColors,
  wrenFonts,
  wrenMotion,
  wrenRadii,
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
 * Native selection control shared by mutually-exclusive choices. The selected
 * state uses the whole surface, a complete outline, and type weight—never an
 * approval mark, side accent, or pill-shaped mini-card.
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
  const reduceMotion = useWrenReducedMotion();
  const [selectionProgress] = useState(
    () => new Animated.Value(selected ? 1 : 0),
  );

  useEffect(() => {
    selectionProgress.stopAnimation();
    if (reduceMotion) {
      selectionProgress.setValue(selected ? 1 : 0);
      return;
    }
    const animation = Animated.timing(selectionProgress, {
      duration: wrenMotion.fast,
      toValue: selected ? 1 : 0,
      useNativeDriver: false,
    });
    animation.start();
    return () => animation.stop();
  }, [reduceMotion, selected, selectionProgress]);

  return (
    <Pressable
      accessibilityHint={accessibilityHint}
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityRole="radio"
      accessibilityState={{ checked: selected, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={[styles.pressable, style]}
      testID={testID}
    >
      {({ pressed }) => (
        <Animated.View
          style={[
            styles.option,
            compact && styles.optionCompact,
            {
              backgroundColor: selectionProgress.interpolate({
                inputRange: [0, 1],
                outputRange: ["rgba(23, 34, 25, 0)", wrenColors.mossSoft],
              }),
              borderColor: selectionProgress.interpolate({
                inputRange: [0, 1],
                outputRange: ["rgba(69, 97, 69, 0)", wrenColors.mossBorder],
              }),
            },
            disabled && styles.disabled,
            pressed && !disabled && styles.pressed,
          ]}
        >
          <View
            style={[styles.copy, children === undefined && styles.labelCopy]}
          >
            {children ?? (
              <Text style={[styles.label, selected && styles.labelSelected]}>
                {label}
              </Text>
            )}
          </View>
        </Animated.View>
      )}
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
    <View accessibilityRole="radiogroup" style={[styles.group, style]}>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  pressable: { minHeight: wrenTargets.action },
  group: { gap: wrenSpace[1] },
  option: {
    alignItems: "center",
    borderColor: "transparent",
    borderRadius: wrenRadii.control,
    borderWidth: 1,
    flexDirection: "row",
    gap: wrenSpace[2],
    justifyContent: "space-between",
    minHeight: wrenTargets.action,
    paddingHorizontal: wrenSpace[3],
    paddingVertical: wrenSpace[2],
    width: "100%",
  },
  optionCompact: {
    minHeight: wrenTargets.action,
    paddingHorizontal: wrenSpace[2],
    paddingVertical: wrenSpace[1],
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
  labelSelected: {
    color: wrenColors.textPrimary,
    fontFamily: wrenFonts.uiSemibold,
  },
  pressed: { backgroundColor: wrenColors.active },
  disabled: { opacity: 0.5 },
});
