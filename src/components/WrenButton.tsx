import { LinearGradient } from "expo-linear-gradient";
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
  variant?: "primary" | "secondary" | "success" | "danger" | "danger-text";
  disabled?: boolean;
  busy?: boolean;
  busyLabel?: string;
  accessibilityHint?: string;
  accessibilityLabel?: string;
  icon?: ReactNode;
  style?: StyleProp<ViewStyle>;
  /** Fill a bounded row height when adjacent button labels wrap differently. */
  fillHeight?: boolean;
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
    fillHeight = false,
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
            fillHeight && styles.fillHeight,
            styles[variant],
            disabled && !busy && styles.disabled,
            disabled &&
              !busy &&
              variant === "primary" &&
              styles.disabledPrimary,
            pressed && !unavailable && styles.pressedDepth,
            pressed && !unavailable && styles[`${variant}Pressed`],
            !reduceMotion && {
              transform: [
                {
                  translateY: pressProgress.interpolate({
                    inputRange: [0, 1],
                    outputRange: [1, 0],
                  }),
                },
              ],
            },
          ]}
        >
          {!unavailable &&
          !pressed &&
          (variant === "primary" ||
            variant === "secondary" ||
            variant === "danger") ? (
            <View pointerEvents="none" style={styles.sheenClip}>
              <LinearGradient
                colors={
                  variant === "primary"
                    ? ["rgba(250, 245, 233, 0.14)", "rgba(250, 245, 233, 0)"]
                    : ["rgba(255, 255, 255, 0.04)", "rgba(255, 255, 255, 0)"]
                }
                end={{ x: 0.5, y: variant === "primary" ? 0.52 : 0.55 }}
                start={{ x: 0.5, y: 0 }}
                style={StyleSheet.absoluteFill}
              />
            </View>
          ) : null}
          <View
            pointerEvents="none"
            style={[styles.focusRing, !focused && styles.hidden]}
          />
          {busy ? (
            <ActivityIndicator
              accessibilityElementsHidden
              color={
                variant === "primary"
                  ? wrenColors.textInverse
                  : variant === "danger" || variant === "danger-text"
                    ? wrenColors.danger
                    : wrenColors.textPrimary
              }
              importantForAccessibility="no-hide-descendants"
              size="small"
              style={styles.iconSlot}
            />
          ) : icon ? (
            <View accessibilityElementsHidden style={styles.iconSlot}>
              {icon}
            </View>
          ) : null}
          <Text
            style={[
              styles.label,
              styles[`${variant}Label`],
              busy || icon ? styles.labelWithIcon : undefined,
              disabled &&
                !busy &&
                variant === "primary" &&
                styles.disabledPrimaryLabel,
            ]}
          >
            {busy ? busyLabel : label}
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
  fillHeight: { flexGrow: 1 },
  primary: {
    ...wrenShadows.control,
    ...wrenTactileBevels.primary,
  },
  secondary: {
    ...wrenShadows.control,
    ...wrenTactileBevels.neutral,
  },
  success: {
    backgroundColor: wrenColors.mossSoft,
    borderColor: wrenColors.mossBorder,
    borderWidth: 1,
  },
  "danger-text": { backgroundColor: "transparent" },
  "danger-textLabel": { color: wrenColors.danger, textAlign: "left" },
  "danger-textPressed": { backgroundColor: wrenColors.dangerSoft },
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
  successLabel: { color: wrenColors.success },
  dangerLabel: { color: wrenColors.danger },
  disabled: { opacity: 0.62, elevation: 0, shadowOpacity: 0 },
  disabledPrimary: {
    opacity: 1,
    backgroundColor: wrenColors.panel,
    borderTopColor: wrenColors.borderSubtle,
    borderLeftColor: wrenColors.borderSubtle,
    borderRightColor: wrenColors.borderSubtle,
    borderBottomColor: wrenColors.borderSubtle,
  },
  disabledPrimaryLabel: { color: wrenColors.textMuted },
  hidden: { opacity: 0 },
  sheenClip: {
    borderRadius: wrenRadii.control - 1,
    bottom: 0,
    left: 0,
    overflow: "hidden",
    position: "absolute",
    right: 0,
    top: 0,
  },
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
  primaryPressed: {
    ...wrenPressedBevels.primary,
    backgroundColor: wrenColors.goldActive,
  },
  secondaryPressed: {
    ...wrenPressedBevels.neutral,
    backgroundColor: wrenColors.active,
  },
  successPressed: { backgroundColor: wrenColors.active },
  dangerPressed: {
    ...wrenPressedBevels.danger,
    backgroundColor: wrenColors.dangerActive,
  },
});
