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
  wrenSpace,
  wrenTargets,
  wrenType,
} from "../design/wren";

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
  const [pressProgress] = useState(() => new Animated.Value(1));
  const animatePress = (toValue: number) => {
    pressProgress.stopAnimation();
    if (reduceMotion) {
      pressProgress.setValue(1);
      return;
    }
    Animated.timing(pressProgress, {
      duration: wrenMotion.fast,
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
      onPress={onPress}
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
              opacity: pressProgress.interpolate({
                inputRange: [0, 1],
                outputRange: [0.82, 1],
              }),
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
          {icon ? (
            <View
              accessibilityElementsHidden
              style={[styles.iconSlot, busy && styles.busyHiddenIcon]}
            >
              {icon}
            </View>
          ) : null}
          {busy ? (
            <View accessibilityElementsHidden style={styles.busyIndicator}>
              <ActivityIndicator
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
          ) : null}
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
    backgroundColor: wrenColors.gold,
    borderBottomColor: "#655239",
    borderColor: wrenColors.goldHover,
    borderTopColor: "rgba(255, 255, 255, 0.16)",
    borderWidth: 1,
  },
  secondary: {
    backgroundColor: wrenColors.inset,
    borderColor: wrenColors.borderStrong,
    borderWidth: 1,
  },
  danger: {
    backgroundColor: wrenColors.dangerSoft,
    borderColor: wrenColors.danger,
    borderWidth: 1,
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
  pressedDepth: { elevation: 0, shadowOpacity: 0.12 },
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
  primaryPressed: { backgroundColor: wrenColors.goldActive },
  secondaryPressed: { backgroundColor: wrenColors.active },
  dangerPressed: { backgroundColor: wrenColors.dangerActive },
});
