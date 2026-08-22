import { Pressable, StyleSheet, Text, View } from "react-native";

import {
  wrenColors,
  wrenFonts,
  wrenRadii,
  wrenSpace,
  wrenTextStyles,
  wrenType,
} from "../../design/wren";
import { WrenIcon } from "../WrenIcon";
import { WrenNotice } from "../WrenNotice";

/**
 * Legacy standalone all-network presentation. Home now uses the selected Home
 * network as the native equivalent when a user switches the total's unit.
 */
export function HomeAllBalanceSummary({
  balanceError,
  balanceText,
  balancesVisible,
  onTogglePrivacy,
  privacyError,
  privacySaving,
}: Readonly<{
  balanceError: boolean;
  balanceText: string;
  balancesVisible: boolean;
  onTogglePrivacy: () => void;
  privacyError: string | undefined;
  privacySaving: boolean;
}>) {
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
      <View
        accessibilityLabel={
          balancesVisible
            ? `Total balance ${balanceText}. Showing US dollars across all enabled networks.`
            : "Total balance hidden"
        }
        accessible
        style={styles.valueAction}
      >
        <Text
          selectable={balancesVisible}
          style={[styles.value, balanceError && styles.errorValue]}
        >
          {balancesVisible ? balanceText : "••••"}
        </Text>
      </View>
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
    minHeight: 48,
    minWidth: 0,
    paddingHorizontal: wrenSpace[3],
    paddingVertical: 0,
  },
  value: {
    color: wrenColors.textPrimary,
    fontFamily: wrenFonts.monoRegular,
    fontSize: wrenType.tabTitle,
    letterSpacing: -0.7,
    lineHeight: 36,
    textAlign: "center",
  },
  errorValue: { color: wrenColors.danger, fontSize: 16, letterSpacing: 0 },
  pressed: { backgroundColor: wrenColors.hover },
  disabled: { opacity: 0.52 },
});
