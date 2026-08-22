import { Pressable, StyleSheet, Text, View } from "react-native";

import {
  wrenColors,
  wrenFonts,
  wrenRadii,
  wrenSpace,
  wrenTextStyles,
} from "../../design/wren";
import { WrenIcon } from "../WrenIcon";
import { WrenNotice } from "../WrenNotice";

export function HomeBalanceSummary({
  allNetworkNativeEquivalent = false,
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
  /** All-network native is a display conversion, never a sum of unlike units. */
  allNetworkNativeEquivalent?: boolean;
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
  const nativeUnitLabel = allNetworkNativeEquivalent
    ? `${nativeSymbol} equivalent`
    : nativeSymbol;
  return (
    <View style={styles.root}>
      <View style={styles.heading}>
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
        accessibilityHint={`Switch between US dollars and ${nativeUnitLabel}`}
        accessibilityLabel={
          balancesVisible
            ? `Total balance ${balanceText}. Showing ${displayUnit === "fiat" ? "US dollars" : nativeUnitLabel}${displayUnit === "native" && allNetworkNativeEquivalent ? ". This converts the all-network dollar total and is not a sum of native units." : ""}`
            : "Total balance hidden"
        }
        accessibilityRole="button"
        onPress={onToggleUnit}
        style={({ pressed }) => [styles.valueAction, pressed && styles.pressed]}
      >
        <Text
          adjustsFontSizeToFit
          minimumFontScale={0.6}
          numberOfLines={1}
          selectable={balancesVisible}
          style={[styles.value, balanceError && styles.errorValue]}
        >
          {balancesVisible ? balanceText : "••••"}
        </Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { alignItems: "center" },
  heading: {
    alignItems: "center",
    flexDirection: "row",
    gap: wrenSpace[1],
    justifyContent: "center",
  },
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
    alignSelf: "stretch",
    borderRadius: wrenRadii.control,
    justifyContent: "center",
    minHeight: 48,
    minWidth: 0,
    paddingHorizontal: wrenSpace[3],
    paddingVertical: 0,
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
  pressed: { backgroundColor: wrenColors.hover },
  disabled: { opacity: 0.52 },
});
