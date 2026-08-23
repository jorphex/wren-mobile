import { useRef } from "react";
import type { StyleProp, ViewStyle } from "react-native";
import { Pressable, StyleSheet, Text, View } from "react-native";

import {
  wrenBevels,
  wrenColors,
  wrenRadii,
  wrenSpace,
  wrenTargets,
  wrenTextStyles,
} from "../design/wren";

export type WrenCheckboxProps = Readonly<{
  checked: boolean;
  label: string;
  onCheckedChange: (checked: boolean) => void | Promise<void>;
  description?: string;
  disabled?: boolean;
  accessibilityHint?: string;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}>;

/** A labelled checkbox whose whole row meets the Wren action target. */
export function WrenCheckbox({
  accessibilityHint,
  checked,
  description,
  disabled = false,
  label,
  onCheckedChange,
  style,
  testID,
}: WrenCheckboxProps) {
  const actionInFlight = useRef(false);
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
      accessibilityRole="checkbox"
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
      <View
        accessibilityElementsHidden
        style={[styles.box, checked && styles.boxChecked]}
      >
        {checked ? <Text style={styles.mark}>✓</Text> : null}
      </View>
      <View style={styles.copy}>
        <Text style={styles.label}>{label}</Text>
        {description ? (
          <Text style={styles.description}>{description}</Text>
        ) : null}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  control: {
    alignItems: "center",
    flexDirection: "row",
    gap: wrenSpace[3],
    minHeight: wrenTargets.action,
    paddingVertical: wrenSpace[2],
  },
  box: {
    ...wrenBevels.sunken,
    alignItems: "center",
    borderRadius: wrenRadii.control,
    height: 24,
    justifyContent: "center",
    width: 24,
  },
  boxChecked: {
    backgroundColor: wrenColors.gold,
    borderBottomColor: "#513E28",
    borderLeftColor: "#C8AC81",
    borderRightColor: "#816A47",
    borderTopColor: "#C8AC81",
  },
  mark: { ...wrenTextStyles.body, color: wrenColors.textInverse },
  copy: { flex: 1, gap: wrenSpace[1], minWidth: 0 },
  label: wrenTextStyles.body,
  description: { ...wrenTextStyles.small, color: wrenColors.textMuted },
  pressed: { backgroundColor: wrenColors.hover },
  disabled: { opacity: 0.48 },
});
