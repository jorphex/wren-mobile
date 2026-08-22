import {
  forwardRef,
  useEffect,
  useState,
  type ComponentRef,
  type ReactNode,
} from "react";
import type { PressableProps, StyleProp, ViewStyle } from "react-native";
import { Animated, Pressable, StyleSheet, Text, View } from "react-native";

import {
  useWrenReducedMotion,
  wrenColors,
  wrenFonts,
  wrenLineHeights,
  wrenRadii,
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
  selected?: boolean;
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
    selected = false,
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
      accessibilityState={{ busy, disabled: unavailable, selected }}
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
            pressed && !unavailable && styles[`${variant}Pressed`],
            !reduceMotion && {
              opacity: pressProgress.interpolate({
                inputRange: [0, 1],
                outputRange: [0.82, 1],
              }),
              transform: [
                {
                  scale: pressProgress.interpolate({
                    inputRange: [0, 1],
                    outputRange: [0.985, 1],
                  }),
                },
              ],
            },
          ]}
        >
          {icon ? <View accessibilityElementsHidden>{icon}</View> : null}
          <Text style={[styles.label, styles[`${variant}Label`]]}>
            {busy ? busyLabel : label}
          </Text>
          {selected ? (
            <Text accessibilityElementsHidden style={styles.selectedCue}>
              Selected
            </Text>
          ) : null}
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
    flexShrink: 1,
    fontFamily: wrenFonts.uiSemibold,
    fontSize: wrenType.control,
    lineHeight: wrenLineHeights.control,
    textAlign: "center",
  },
  primaryLabel: { color: wrenColors.textInverse },
  secondaryLabel: { color: wrenColors.textPrimary },
  dangerLabel: { color: wrenColors.danger },
  selectedCue: {
    color: wrenColors.textPrimary,
    fontFamily: wrenFonts.uiSemibold,
    fontSize: wrenType.caption,
    lineHeight: wrenLineHeights.caption,
    textDecorationLine: "underline",
  },
  disabled: { opacity: 0.52 },
  primaryPressed: { backgroundColor: wrenColors.goldActive },
  secondaryPressed: { backgroundColor: wrenColors.active },
  dangerPressed: { backgroundColor: wrenColors.dangerActive },
});
