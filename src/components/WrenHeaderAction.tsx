import { forwardRef, useState, type ComponentRef } from "react";
import type { WrenIconName } from "./WrenIcon";
import { Animated, Pressable, StyleSheet, Text, View } from "react-native";

import {
  wrenColors,
  wrenFonts,
  wrenPressedBevels,
  wrenRadii,
  wrenShadows,
  wrenSpace,
  wrenTactileBevels,
  wrenTargets,
  wrenTextStyles,
} from "../design/wren";
import { WrenIcon } from "./WrenIcon";
import { useWrenPressFeedback } from "./useWrenPressFeedback";

type WrenHeaderActionContent =
  | { readonly icon: WrenIconName; readonly label?: never }
  | { readonly icon?: never; readonly label: string };

type WrenHeaderActionProps = Readonly<{
  readonly accessibilityLabel: string;
  readonly busy?: boolean;
  readonly disabled?: boolean;
  readonly onPress: () => void;
}> &
  WrenHeaderActionContent;

export const WrenHeaderAction = forwardRef<
  ComponentRef<typeof Pressable>,
  WrenHeaderActionProps
>(function WrenHeaderAction(
  { accessibilityLabel, busy = false, disabled = false, icon, label, onPress },
  ref,
) {
  const unavailable = busy || disabled;
  const [focused, setFocused] = useState(false);
  const pressFeedback = useWrenPressFeedback(unavailable);
  return (
    <Pressable
      ref={ref}
      accessibilityLabel={accessibilityLabel}
      accessibilityRole="button"
      accessibilityState={{ busy, disabled: unavailable }}
      disabled={unavailable}
      hitSlop={4}
      onBlur={() => setFocused(false)}
      onFocus={() => setFocused(true)}
      onPress={onPress}
      onPressIn={pressFeedback.onPressIn}
      onPressOut={pressFeedback.onPressOut}
    >
      <Animated.View
        style={[
          styles.action,
          pressFeedback.style,
          unavailable && styles.disabled,
          pressFeedback.pressed && styles.pressed,
        ]}
      >
        <View
          pointerEvents="none"
          style={[styles.focusRing, !focused && styles.hidden]}
        />
        {icon ? (
          <WrenIcon color={wrenColors.gold} name={icon} size={18} />
        ) : (
          <Text style={styles.label}>{label}</Text>
        )}
      </Animated.View>
    </Pressable>
  );
});

WrenHeaderAction.displayName = "WrenHeaderAction";

const styles = StyleSheet.create({
  action: {
    ...wrenShadows.control,
    ...wrenTactileBevels.neutral,
    alignItems: "center",
    borderRadius: wrenRadii.control,
    justifyContent: "center",
    minHeight: wrenTargets.action,
    minWidth: wrenTargets.action,
    paddingHorizontal: wrenSpace[2],
  },
  label: {
    ...wrenTextStyles.small,
    color: wrenColors.gold,
    fontFamily: wrenFonts.uiSemibold,
  },
  pressed: {
    ...wrenPressedBevels.neutral,
    backgroundColor: wrenColors.active,
    elevation: 0,
  },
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
  hidden: { opacity: 0 },
  disabled: { opacity: 0.48 },
});
