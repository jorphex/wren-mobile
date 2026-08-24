import {
  forwardRef,
  useEffect,
  useState,
  type ComponentRef,
  type ReactNode,
} from "react";
import type { PressableProps, StyleProp, ViewStyle } from "react-native";
import {
  ActivityIndicator,
  Animated,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";

import {
  useWrenReducedMotion,
  wrenColors,
  wrenFonts,
  wrenLineHeights,
  wrenRadii,
  wrenShadows,
  wrenMotion,
  wrenPressedBevels,
  wrenSpace,
  wrenTactileBevels,
  wrenTargets,
  wrenType,
} from "../design/wren";
import { wrenTactileFeedback } from "./WrenHaptics";

export type WrenButtonProps = Readonly<{
  label: string;
  onPress: NonNullable<PressableProps["onPress"]>;
  variant?: "primary" | "secondary" | "danger";
  disabled?: boolean;
  busy?: boolean;
  busyLabel?: string;
  accessibilityHint?: string;
  accessibilityLabel?: string;
  icon?: ReactNode;
  style?: StyleProp<ViewStyle>;
  testID?: string;
  /** Opt in only for deliberate tactile actions; ordinary navigation stays quiet. */
  feedback?: "none" | "impact";
}>;

export const WrenButton = forwardRef<
  ComponentRef<typeof Pressable>,
  WrenButtonProps
>(function WrenButton(
  {
    accessibilityHint,
    accessibilityLabel,
    busy = false,
    busyLabel = "Please wait",
    disabled = false,
    feedback = "none",
    icon,
    label,
    onPress,
    style,
    testID,
    variant = "primary",
  },
  ref,
) {
  const reduceMotion = useWrenReducedMotion();
  const unavailable = disabled || busy;
  const [focused, setFocused] = useState(false);
  const [pressProgress] = useState(() => new Animated.Value(1));
  const animatePress = (toValue: number) => {
    pressProgress.stopAnimation();
    if (reduceMotion) {
      pressProgress.setValue(1);
      return;
    }
    Animated.timing(pressProgress, {
      duration: wrenMotion.tactile,
      toValue,
      useNativeDriver: true,
    }).start();
  };
  useEffect(
    () => () => {
      pressProgress.stopAnimation();
    },
    [pressProgress],
  );
  return (
    <Pressable
      ref={ref}
      accessibilityHint={accessibilityHint}
      accessibilityLabel={busy ? busyLabel : (accessibilityLabel ?? label)}
      accessibilityRole="button"
      accessibilityState={{ busy, disabled: unavailable }}
      disabled={unavailable}
      onBlur={() => setFocused(false)}
      onFocus={() => setFocused(true)}
      onPress={(event) => {
        if (feedback === "impact") wrenTactileFeedback();
        onPress(event);
      }}
      onPressIn={() => animatePress(0)}
      onPressOut={() => animatePress(1)}
      style={style}
      testID={testID}
    >
      {({ pressed }) => (
        <Animated.View
          style={[
            styles.base,
            styles[variant],
            unavailable && styles.disabled,
            pressed && !unavailable && styles.pressedDepth,
            pressed && !unavailable && styles[`${variant}Pressed`],
            !reduceMotion && {
              transform: [
                {
                  translateY: pressProgress.interpolate({
                    inputRange: [0, 1],
                    outputRange: [2, 0],
                  }),
                },
              ],
            },
          ]}
        >
          <View
            pointerEvents="none"
            style={[styles.focusRing, !focused && styles.hidden]}
          />
          {icon ? (
            <View
              accessibilityElementsHidden
              style={[styles.iconSlot, busy && styles.busyHiddenIcon]}
            >
              {icon}
            </View>
          ) : null}
          <View
            accessibilityElementsHidden
            style={[styles.busyIndicator, !busy && styles.hidden]}
          >
            <ActivityIndicator
              animating={busy}
              color={
                variant === "primary"
                  ? wrenColors.textInverse
                  : variant === "danger"
                    ? wrenColors.danger
                    : wrenColors.textPrimary
              }
              size="small"
            />
          </View>
          <Text
            style={[
              styles.label,
              styles[`${variant}Label`],
              icon ? styles.labelWithIcon : undefined,
              busy && styles.busyHiddenLabel,
            ]}
          >
            {label}
          </Text>
        </Animated.View>
      )}
    </Pressable>
  );
});

WrenButton.displayName = "WrenButton";

const styles = StyleSheet.create({
  base: {
    alignItems: "center",
    borderRadius: wrenRadii.control,
    flexDirection: "row",
    gap: wrenSpace[2],
    justifyContent: "center",
    minHeight: wrenTargets.action,
    paddingHorizontal: wrenSpace[4],
    paddingVertical: wrenSpace[3],
  },
  primary: {
    ...wrenShadows.control,
    ...wrenTactileBevels.primary,
  },
  secondary: {
    ...wrenShadows.control,
    ...wrenTactileBevels.neutral,
  },
  danger: {
    ...wrenShadows.control,
    ...wrenTactileBevels.danger,
  },
  label: {
    flexGrow: 1,
    flexShrink: 1,
    fontFamily: wrenFonts.uiSemibold,
    fontSize: wrenType.control,
    lineHeight: wrenLineHeights.control,
    includeFontPadding: false,
    textAlign: "center",
    textAlignVertical: "center",
  },
  labelWithIcon: { paddingHorizontal: wrenSpace[5] },
  iconSlot: {
    left: wrenSpace[4],
    position: "absolute",
  },
  primaryLabel: { color: wrenColors.textInverse },
  secondaryLabel: { color: wrenColors.textPrimary },
  dangerLabel: { color: wrenColors.danger },
  disabled: { opacity: 0.52 },
  hidden: { opacity: 0 },
  pressedDepth: { elevation: 0, shadowOpacity: 0.12 },
  focusRing: {
    borderColor: wrenColors.focus,
    borderRadius: wrenRadii.control,
    borderWidth: 1,
    bottom: -3,
    left: -3,
    position: "absolute",
    right: -3,
    top: -3,
  },
  busyHiddenIcon: { opacity: 0 },
  busyHiddenLabel: { opacity: 0 },
  busyIndicator: {
    alignItems: "center",
    bottom: 0,
    justifyContent: "center",
    left: 0,
    position: "absolute",
    right: 0,
    top: 0,
  },
  primaryPressed: {
    ...wrenPressedBevels.primary,
    backgroundColor: wrenColors.goldActive,
  },
  secondaryPressed: {
    ...wrenPressedBevels.neutral,
    backgroundColor: wrenColors.active,
  },
  dangerPressed: {
    ...wrenPressedBevels.danger,
    backgroundColor: wrenColors.dangerActive,
  },
});
