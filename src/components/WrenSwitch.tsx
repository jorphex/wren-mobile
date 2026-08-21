import { useEffect, useRef, useState } from "react";
import type { StyleProp, ViewStyle } from "react-native";
import { Animated, Pressable, StyleSheet, Text, View } from "react-native";

import {
  useWrenReducedMotion,
  wrenColors,
  wrenMotion,
  wrenRadii,
  wrenSpace,
  wrenTargets,
  wrenTextStyles,
} from "../design/wren";

export type WrenSwitchProps = Readonly<{
  checked: boolean;
  compact?: boolean;
  label: string;
  onCheckedChange: (checked: boolean) => void | Promise<void>;
  description?: string;
  disabled?: boolean;
  accessibilityHint?: string;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}>;

/** A labelled native-style switch with an honest, motion-aware state change. */
export function WrenSwitch({
  accessibilityHint,
  checked,
  compact = false,
  description,
  disabled = false,
  label,
  onCheckedChange,
  style,
  testID,
}: WrenSwitchProps) {
  const reduceMotion = useWrenReducedMotion();
  const [progress] = useState(() => new Animated.Value(checked ? 1 : 0));
  const actionInFlight = useRef(false);

  useEffect(() => {
    progress.stopAnimation();
    if (reduceMotion) {
      progress.setValue(checked ? 1 : 0);
      return;
    }
    const animation = Animated.timing(progress, {
      duration: wrenMotion.fast,
      toValue: checked ? 1 : 0,
      useNativeDriver: true,
    });
    animation.start();
    return () => animation.stop();
  }, [checked, progress, reduceMotion]);

  const requestChange = () => {
    if (disabled || actionInFlight.current) return;
    actionInFlight.current = true;
    try {
      const result = onCheckedChange(!checked);
      if (result && typeof result.then === "function") {
        void result.then(
          () => {
            actionInFlight.current = false;
          },
          () => {
            actionInFlight.current = false;
          },
        );
      } else {
        actionInFlight.current = false;
      }
    } catch {
      actionInFlight.current = false;
    }
  };

  return (
    <Pressable
      accessibilityHint={accessibilityHint}
      accessibilityLabel={label}
      accessibilityRole="switch"
      accessibilityState={{ checked, disabled }}
      disabled={disabled}
      onPress={requestChange}
      style={({ pressed }) => [
        styles.control,
        disabled && styles.disabled,
        pressed && !disabled && styles.pressed,
        style,
      ]}
      testID={testID}
    >
      {!compact ? (
        <View style={styles.copy}>
          <Text style={styles.label}>{label}</Text>
          {description ? (
            <Text style={styles.description}>{description}</Text>
          ) : null}
        </View>
      ) : null}
      <View
        accessibilityElementsHidden
        style={[styles.track, checked && styles.trackChecked]}
      >
        <Animated.View
          style={[
            styles.thumb,
            {
              transform: [
                {
                  translateX: progress.interpolate({
                    inputRange: [0, 1],
                    outputRange: [0, 18],
                  }),
                },
              ],
            },
          ]}
        />
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  control: {
    alignItems: "center",
    borderBottomColor: wrenColors.borderSubtle,
    borderBottomWidth: StyleSheet.hairlineWidth,
    flexDirection: "row",
    gap: wrenSpace[3],
    minHeight: 64,
    paddingVertical: wrenSpace[3],
  },
  copy: { flex: 1, gap: wrenSpace[1], minWidth: 0 },
  label: wrenTextStyles.body,
  description: { ...wrenTextStyles.small, color: wrenColors.textMuted },
  track: {
    backgroundColor: wrenColors.inset,
    borderColor: wrenColors.borderStrong,
    borderRadius: wrenRadii.pill,
    borderWidth: 1,
    height: 26,
    justifyContent: "center",
    paddingHorizontal: 3,
    width: wrenTargets.action,
  },
  trackChecked: {
    backgroundColor: wrenColors.gold,
    borderColor: wrenColors.gold,
  },
  thumb: {
    backgroundColor: wrenColors.textPrimary,
    borderRadius: wrenRadii.pill,
    height: 18,
    width: 18,
  },
  pressed: { backgroundColor: wrenColors.hover },
  disabled: { opacity: 0.48 },
});
