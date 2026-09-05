import { useState } from "react";
import { Animated, Pressable, StyleSheet, Text, View } from "react-native";
import Svg, { Defs, RadialGradient, Rect, Stop } from "react-native-svg";

import {
  wrenColors,
  wrenFonts,
  wrenRadii,
  wrenSpace,
  wrenTextStyles,
} from "../../design/wren";
import { wrenSelectionFeedback } from "../WrenHaptics";
import { WrenIcon } from "../WrenIcon";
import { WrenNotice } from "../WrenNotice";
import { WrenFilmFrame } from "../WrenSurface";
import { useWrenPressFeedback } from "../useWrenPressFeedback";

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
  const [unitFocused, setUnitFocused] = useState(false);
  const unitPress = useWrenPressFeedback();
  const nativeUnitLabel = allNetworkNativeEquivalent
    ? `${nativeSymbol} equivalent`
    : nativeSymbol;
  const visibleUnitLabel =
    displayUnit === "fiat"
      ? "USD"
      : allNetworkNativeEquivalent
        ? `≈ ${nativeSymbol}`
        : nativeSymbol;
  return (
    <View style={styles.root}>
      <WrenFilmFrame contentStyle={styles.summary}>
        <HomeBalanceDusk />
        <View style={styles.labelRow}>
          <Text style={styles.label}>Portfolio balance</Text>
          <Pressable
            accessibilityHint={
              balancesVisible ? "Hide balance amounts" : "Show balance amounts"
            }
            accessibilityLabel={
              balancesVisible ? "Hide balances" : "Show balances"
            }
            accessibilityRole="button"
            accessibilityState={{
              busy: privacySaving,
              disabled: privacySaving,
            }}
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
        <View style={styles.balanceRow}>
          <Pressable
            accessibilityHint={`Switch between US dollars and ${nativeUnitLabel}`}
            accessibilityLabel={
              balancesVisible
                ? `Portfolio balance ${balanceText}. Showing ${displayUnit === "fiat" ? "US dollars" : nativeUnitLabel}${displayUnit === "native" && allNetworkNativeEquivalent ? ". This converts the all-network dollar total and is not a sum of native units." : ""}`
                : `Portfolio balance hidden. Showing ${displayUnit === "fiat" ? "US dollars" : nativeUnitLabel}`
            }
            accessibilityRole="button"
            onBlur={() => setUnitFocused(false)}
            onFocus={() => setUnitFocused(true)}
            onPress={() => {
              wrenSelectionFeedback();
              onToggleUnit();
            }}
            onPressIn={unitPress.onPressIn}
            onPressOut={unitPress.onPressOut}
            style={styles.valueAction}
          >
            <Text
              selectable={balancesVisible}
              style={[styles.value, balanceError && styles.errorValue]}
            >
              {balancesVisible ? balanceText : "••••"}
            </Text>
            <Animated.View
              accessibilityElementsHidden
              style={[
                styles.unitBadge,
                unitPress.style,
                unitPress.pressed && styles.unitBadgePressed,
              ]}
            >
              {unitFocused ? (
                <View pointerEvents="none" style={styles.unitFocusRing} />
              ) : null}
              <Text style={styles.unitLabel}>{visibleUnitLabel}</Text>
            </Animated.View>
          </Pressable>
        </View>
      </WrenFilmFrame>
      {privacyError ? (
        <WrenNotice
          message={privacyError}
          title="Privacy setting unchanged"
          tone="danger"
        />
      ) : null}
    </View>
  );
}

/**
 * Restrained production counterpart to the approved mock's faint dusk glow.
 * Bounded and vector so it never becomes a route-sized raster on transitions.
 */
function HomeBalanceDusk() {
  return (
    <View accessibilityElementsHidden pointerEvents="none" style={styles.dusk}>
      <Svg
        height="100%"
        preserveAspectRatio="none"
        viewBox="0 0 360 120"
        width="100%"
      >
        <Defs>
          <RadialGradient
            cx="50%"
            cy="-6%"
            fx="50%"
            fy="-6%"
            id="wrenBalanceDusk"
            r="92%"
          >
            <Stop offset="0" stopColor={wrenColors.gold} stopOpacity={0.13} />
            <Stop
              offset="0.44"
              stopColor={wrenColors.ember}
              stopOpacity={0.055}
            />
            <Stop offset="0.74" stopColor={wrenColors.ember} stopOpacity={0} />
          </RadialGradient>
        </Defs>
        <Rect fill="url(#wrenBalanceDusk)" height="100%" width="100%" />
      </Svg>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { alignItems: "stretch", gap: wrenSpace[2] },
  summary: {
    justifyContent: "flex-start",
    minHeight: 84,
    overflow: "hidden",
    paddingBottom: wrenSpace[2],
    paddingHorizontal: wrenSpace[3],
    paddingTop: wrenSpace[3],
    position: "relative",
  },
  dusk: {
    bottom: 0,
    left: 0,
    position: "absolute",
    right: 0,
    top: 0,
    zIndex: 0,
  },
  labelRow: {
    marginTop: -8,
    marginBottom: -4,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  balanceRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: wrenSpace[2],
    zIndex: 1,
  },
  label: {
    ...wrenTextStyles.caption,
    color: wrenColors.textMuted,
    fontFamily: wrenFonts.monoSemibold,
    letterSpacing: 1.4,
    textTransform: "uppercase",
    zIndex: 1,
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
    flex: 1,
    flexDirection: "row",
    gap: wrenSpace[2],
    justifyContent: "flex-start",
    minHeight: 48,
    minWidth: 0,
    paddingHorizontal: 0,
    paddingVertical: 0,
  },
  value: {
    ...wrenTextStyles.balance,
    flexShrink: 1,
    textAlign: "left",
  },
  errorValue: { ...wrenTextStyles.body, color: wrenColors.danger },
  unitBadge: {
    alignItems: "center",
    borderRadius: wrenRadii.control,
    justifyContent: "center",
    minHeight: 28,
    minWidth: 40,
    paddingHorizontal: wrenSpace[2],
  },
  unitBadgePressed: {
    backgroundColor: wrenColors.active,
    elevation: 0,
  },
  unitLabel: {
    ...wrenTextStyles.caption,
    color: wrenColors.textMuted,
    fontFamily: wrenFonts.monoRegular,
  },
  unitFocusRing: {
    borderColor: wrenColors.focus,
    borderRadius: wrenRadii.control,
    borderWidth: 1,
    bottom: -3,
    left: -3,
    position: "absolute",
    right: -3,
    top: -3,
  },
  pressed: { backgroundColor: wrenColors.hover },
  disabled: { opacity: 0.52 },
});
