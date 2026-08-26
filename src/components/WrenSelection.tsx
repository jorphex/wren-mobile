import { useEffect, useState, type PropsWithChildren } from "react";
import type { StyleProp, ViewStyle } from "react-native";
import { Animated, Pressable, StyleSheet, Text, View } from "react-native";

import {
  useWrenReducedMotion,
  wrenColors,
  wrenFonts,
  wrenMotion,
  wrenPressedBevels,
  wrenRadii,
  wrenSelectionInset,
  wrenShadows,
  wrenSpace,
  wrenTactileBevels,
  wrenTargets,
  wrenTextStyles,
} from "../design/wren";
import { useWrenPressFeedback } from "./useWrenPressFeedback";
import { wrenSelectionFeedback } from "./WrenHaptics";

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
  const pressFeedback = useWrenPressFeedback(disabled || selected);
  const select = () => {
    if (!selected && !disabled) wrenSelectionFeedback();
    onPress();
  };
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
      useNativeDriver: true,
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
      onPress={select}
      onPressIn={pressFeedback.onPressIn}
      onPressOut={pressFeedback.onPressOut}
      style={[styles.pressable, style]}
      testID={testID}
    >
      {({ pressed }) => (
        <Animated.View style={pressFeedback.style}>
          <Animated.View
            style={[
              styles.option,
              compact && styles.optionCompact,
              disabled && styles.disabled,
              pressed && !disabled && !selected && styles.pressed,
            ]}
          >
            <Animated.View
              pointerEvents="none"
              style={[
                styles.selectionSurface,
                compact && styles.selectionSurfaceCompact,
                { opacity: selectionProgress },
              ]}
            />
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
    ...wrenShadows.control,
    ...wrenTactileBevels.neutral,
    alignItems: "center",
    borderRadius: wrenRadii.control,
    flexDirection: "row",
    gap: wrenSpace[2],
    justifyContent: "space-between",
    minHeight: wrenTargets.action,
    paddingHorizontal: wrenSpace[3],
    paddingVertical: wrenSpace[2],
    width: "100%",
  },
  optionCompact: {
    backgroundColor: wrenColors.subtle,
    borderBottomWidth: 0,
    borderLeftWidth: 0,
    borderRadius: wrenRadii.chip,
    borderRightWidth: 0,
    borderTopWidth: 0,
    elevation: 0,
    minHeight: wrenTargets.action,
    paddingHorizontal: wrenSpace[2],
    paddingVertical: wrenSpace[1],
    shadowOpacity: 0,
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
    color: wrenColors.goldHover,
    fontFamily: wrenFonts.uiSemibold,
  },
  selectionSurface: {
    ...StyleSheet.absoluteFill,
    ...wrenSelectionInset,
    borderRadius: wrenRadii.control,
  },
  selectionSurfaceCompact: {
    backgroundColor: wrenColors.goldSoft,
    borderBottomWidth: 0,
    borderLeftWidth: 0,
    borderRadius: wrenRadii.chip,
    borderRightWidth: 0,
    borderTopWidth: 0,
  },
  pressed: {
    ...wrenPressedBevels.neutral,
    backgroundColor: wrenColors.active,
    elevation: 0,
  },
  disabled: { opacity: 0.5 },
});
