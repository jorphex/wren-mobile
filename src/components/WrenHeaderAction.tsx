import type { WrenIconName } from "./WrenIcon";
import { Pressable, StyleSheet, Text } from "react-native";

import {
  wrenColors,
  wrenFonts,
  wrenRadii,
  wrenSpace,
  wrenTargets,
  wrenTextStyles,
} from "../design/wren";
import { WrenIcon } from "./WrenIcon";

type WrenHeaderActionContent =
  | { readonly icon: WrenIconName; readonly label?: never }
  | { readonly icon?: never; readonly label: string };

export function WrenHeaderAction({
  accessibilityLabel,
  busy = false,
  disabled = false,
  icon,
  label,
  onPress,
}: Readonly<{
  readonly accessibilityLabel: string;
  readonly busy?: boolean;
  readonly disabled?: boolean;
  readonly onPress: () => void;
}> &
  WrenHeaderActionContent) {
  const unavailable = busy || disabled;
  return (
    <Pressable
      accessibilityLabel={accessibilityLabel}
      accessibilityRole="button"
      accessibilityState={{ busy, disabled: unavailable }}
      disabled={unavailable}
      hitSlop={4}
      onPress={onPress}
      style={({ pressed }) => [
        styles.action,
        unavailable && styles.disabled,
        pressed && !unavailable && styles.pressed,
      ]}
    >
      {icon ? (
        <WrenIcon color={wrenColors.gold} name={icon} size={18} />
      ) : (
        <Text style={styles.label}>{label}</Text>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  action: {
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
  pressed: { backgroundColor: wrenColors.hover },
  disabled: { opacity: 0.48 },
});
