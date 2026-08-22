import { Pressable, StyleSheet, Text, View } from "react-native";

import {
  useWrenLargeTextLayout,
  wrenColors,
  wrenFonts,
  wrenRadii,
  wrenSpace,
  wrenTextStyles,
} from "../../design/wren";
import { WrenIcon } from "../WrenIcon";
import { WrenNotice } from "../WrenNotice";

export function HomeBalanceSummary({
  balanceError,
  balanceText,
  balancesVisible,
  displayUnit,
  nativeSymbol,
  onTogglePrivacy,
  onToggleUnit,
  privacyError,
  privacySaving,
}: Readonly<{
  balanceError: boolean;
  balanceText: string;
  balancesVisible: boolean;
  displayUnit: "fiat" | "native";
  nativeSymbol: string;
  onTogglePrivacy: () => void;
  onToggleUnit: () => void;
  privacyError: string | undefined;
  privacySaving: boolean;
}>) {
  const largeText = useWrenLargeTextLayout();
  return (
    <View style={styles.root}>
      <View style={[styles.heading, largeText && styles.headingLargeText]}>
        <Text style={styles.label}>Total balance</Text>
        <Pressable
          accessibilityHint={
            balancesVisible ? "Hide balance amounts" : "Show balance amounts"
          }
          accessibilityLabel={
            balancesVisible ? "Hide balances" : "Show balances"
          }
          accessibilityRole="button"
          accessibilityState={{ busy: privacySaving, disabled: privacySaving }}
          disabled={privacySaving}
          onPress={onTogglePrivacy}
          style={({ pressed }) => [
            styles.visibility,
            pressed && styles.pressed,
            privacySaving && styles.disabled,
          ]}
        >
          <WrenIcon
            color={wrenColors.textSecondary}
            name={balancesVisible ? "eye" : "eye-off"}
            size={18}
          />
        </Pressable>
      </View>
      {privacyError ? (
        <WrenNotice
          message={privacyError}
          title="Privacy setting unchanged"
          tone="danger"
        />
      ) : null}
      <Pressable
        accessibilityHint={`Switch between US dollars and ${nativeSymbol}`}
        accessibilityLabel={
          balancesVisible
            ? `Total balance ${balanceText}. Showing ${displayUnit === "fiat" ? "US dollars" : nativeSymbol}`
            : "Total balance hidden"
        }
        accessibilityRole="button"
        onPress={onToggleUnit}
        style={({ pressed }) => [styles.valueAction, pressed && styles.pressed]}
      >
        <Text
          selectable={balancesVisible}
          style={[styles.value, balanceError && styles.errorValue]}
        >
          {balancesVisible ? balanceText : "••••"}
        </Text>
        <Text style={styles.unitHint}>
          {displayUnit === "fiat" ? "USD" : nativeSymbol} · Tap to switch
        </Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { alignItems: "center", gap: wrenSpace[1] },
  heading: {
    alignItems: "center",
    flexDirection: "row",
    gap: wrenSpace[1],
    justifyContent: "center",
  },
  headingLargeText: { flexWrap: "wrap" },
  label: {
    ...wrenTextStyles.caption,
    color: wrenColors.textMuted,
    fontFamily: wrenFonts.uiSemibold,
    letterSpacing: 0.6,
    textTransform: "uppercase",
  },
  visibility: {
    alignItems: "center",
    borderRadius: wrenRadii.control,
    justifyContent: "center",
    minHeight: 48,
    minWidth: 48,
  },
  valueAction: {
    alignItems: "center",
    borderRadius: wrenRadii.control,
    justifyContent: "center",
    minHeight: 64,
    minWidth: 180,
    paddingHorizontal: wrenSpace[3],
    paddingVertical: wrenSpace[1],
  },
  value: {
    color: wrenColors.textPrimary,
    fontFamily: wrenFonts.monoRegular,
    fontSize: 28,
    letterSpacing: -0.7,
    lineHeight: 36,
    textAlign: "center",
  },
  errorValue: { color: wrenColors.danger, fontSize: 16, letterSpacing: 0 },
  unitHint: { ...wrenTextStyles.caption, color: wrenColors.textMuted },
  pressed: { backgroundColor: wrenColors.hover },
  disabled: { opacity: 0.52 },
});
