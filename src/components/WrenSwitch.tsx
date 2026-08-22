import {
  useEffect,
  useRef,
  useState,
  type ComponentRef,
  type Ref,
} from "react";
import type { StyleProp, ViewStyle } from "react-native";
import { Animated, Pressable, StyleSheet, Text, View } from "react-native";

import {
  useWrenReducedMotion,
  wrenColors,
  wrenMotion,
  wrenSpace,
  wrenTargets,
  wrenTextStyles,
} from "../design/wren";

export const WREN_SWITCH_GEOMETRY = Object.freeze({
  borderWidth: 1,
  height: 24,
  padding: 2,
  thumb: 18,
  width: 44,
});

export function wrenSwitchThumbTravel(): number {
  const { borderWidth, padding, thumb, width } = WREN_SWITCH_GEOMETRY;
  return width - thumb - 2 * (padding + borderWidth);
}

export type WrenSwitchProps = Readonly<{
  checked: boolean;
  compact?: boolean;
  label: string;
  onCheckedChange: (checked: boolean) => void | Promise<void>;
  description?: string;
  disabled?: boolean;
  accessibilityHint?: string;
  controlRef?: Ref<ComponentRef<typeof Pressable>>;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}>;

/** A labelled native-style switch with an honest, motion-aware state change. */
export function WrenSwitch({
  accessibilityHint,
  checked,
  compact = false,
  controlRef,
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
      ref={controlRef}
      style={({ pressed }) => [
        styles.control,
        compact && styles.controlCompact,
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
                    outputRange: [0, wrenSwitchThumbTravel()],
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
  controlCompact: {
    borderBottomWidth: 0,
    justifyContent: "center",
    minHeight: wrenTargets.action,
    minWidth: wrenTargets.action,
    paddingVertical: 0,
  },
  copy: { flex: 1, gap: wrenSpace[1], minWidth: 0 },
  label: wrenTextStyles.body,
  description: { ...wrenTextStyles.small, color: wrenColors.textMuted },
  track: {
    backgroundColor: wrenColors.inset,
    borderColor: wrenColors.borderStrong,
    borderRadius: 2,
    borderWidth: 1,
    height: WREN_SWITCH_GEOMETRY.height,
    justifyContent: "center",
    paddingHorizontal: WREN_SWITCH_GEOMETRY.padding,
    width: WREN_SWITCH_GEOMETRY.width,
  },
  trackChecked: {
    backgroundColor: wrenColors.moss,
    borderColor: wrenColors.moss,
  },
  thumb: {
    backgroundColor: wrenColors.textPrimary,
    borderRadius: 0,
    height: WREN_SWITCH_GEOMETRY.thumb,
    width: WREN_SWITCH_GEOMETRY.thumb,
  },
  pressed: { backgroundColor: wrenColors.hover },
  disabled: { opacity: 0.48 },
});
