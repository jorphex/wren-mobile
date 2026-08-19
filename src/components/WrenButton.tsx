import type { ReactNode } from "react";
import type { PressableProps, StyleProp, ViewStyle } from "react-native";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { wrenColors, wrenFonts, wrenRadii, wrenSpace } from "../design/wren";

export type WrenButtonProps = Readonly<{
  label: string;
  onPress: NonNullable<PressableProps["onPress"]>;
  variant?: "primary" | "secondary" | "danger";
  disabled?: boolean;
  busy?: boolean;
  busyLabel?: string;
  accessibilityHint?: string;
  icon?: ReactNode;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}>;

export function WrenButton({
  accessibilityHint,
  busy = false,
  busyLabel = "Working…",
  disabled = false,
  icon,
  label,
  onPress,
  style,
  testID,
  variant = "primary",
}: WrenButtonProps) {
  const unavailable = disabled || busy;
  return (
    <Pressable
      accessibilityHint={accessibilityHint}
      accessibilityLabel={busy ? busyLabel : label}
      accessibilityRole="button"
      accessibilityState={{ busy, disabled: unavailable }}
      disabled={unavailable}
      onPress={onPress}
      style={({ pressed }) => [
        styles.base,
        styles[variant],
        unavailable && styles.disabled,
        pressed && !unavailable && styles[`${variant}Pressed`],
        pressed && !unavailable && styles.pressed,
        style,
      ]}
      testID={testID}
    >
      {icon ? <View accessibilityElementsHidden>{icon}</View> : null}
      <Text style={[styles.label, styles[`${variant}Label`]]}>
        {busy ? busyLabel : label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: {
    alignItems: "center",
    borderRadius: wrenRadii.control,
    flexDirection: "row",
    gap: wrenSpace[2],
    justifyContent: "center",
    minHeight: 48,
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
    fontFamily: wrenFonts.uiSemibold,
    fontSize: 14,
    lineHeight: 19,
  },
  primaryLabel: { color: wrenColors.textInverse },
  secondaryLabel: { color: wrenColors.textPrimary },
  dangerLabel: { color: wrenColors.danger },
  disabled: { opacity: 0.52 },
  primaryPressed: { backgroundColor: wrenColors.goldActive },
  secondaryPressed: { backgroundColor: wrenColors.active },
  dangerPressed: { backgroundColor: "#351C1A" },
  pressed: { transform: [{ translateY: 1 }] },
});
