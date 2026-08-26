import { useState } from "react";
import { Animated, Pressable, StyleSheet, Text, View } from "react-native";
import Svg, {
  Circle,
  Defs,
  Path,
  RadialGradient,
  Rect,
  Stop,
} from "react-native-svg";

import {
  wrenColors,
  wrenFonts,
  wrenPressedBevels,
  wrenRadii,
  wrenShadows,
  wrenSpace,
  wrenTactileBevels,
  wrenTextStyles,
} from "../../design/wren";
import { wrenSelectionFeedback } from "../WrenHaptics";
import { WrenIcon } from "../WrenIcon";
import { WrenNotice } from "../WrenNotice";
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
      <View style={styles.summary}>
        <HomeBalanceDusk />
        <HomeBalanceHorizon />
        <Text style={styles.label}>Portfolio balance</Text>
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
      </View>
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

/** Restrained production counterpart to the approved mock's grounded horizon. */
function HomeBalanceHorizon() {
  return (
    <View accessibilityElementsHidden pointerEvents="none" style={styles.art}>
      <Svg height="100%" viewBox="0 0 480 112" width="100%">
        <Path
          d="M0 82 28 70l18 7 28-24 22 20 30-35 30 38 32-27 28 30 24-22 25 21 31-39 32 35 23-23 31 29 25-18 43 28v22H0Z"
          fill={wrenColors.subtle}
        />
        <Path
          d="m0 91 42-22 24 17 38-30 32 33 38-21 29 18 44-31 36 31 36-18 35 18 42-27 39 29 65-13v37H0Z"
          fill={wrenColors.mossSoft}
        />
        <Path
          d="M0 98c73-13 118-6 176-1 70 7 113-13 184-8 39 3 78 10 120 4v19H0Z"
          fill={wrenColors.inset}
        />
        <Path
          d="m55 56 11-22 11 22h-6l9 17H52l9-17ZM103 49l10-20 10 20h-5l8 15h-26l8-15ZM334 53l12-24 12 24h-6l10 18h-31l9-18ZM390 58l10-20 10 20h-5l8 15h-26l8-15Z"
          fill={wrenColors.borderSubtle}
        />
        <Path d="m220 74 25-18 26 18v31h-51Z" fill={wrenColors.goldSoft} />
        <Path d="M225 76h41v29h-41Z" fill={wrenColors.elevated} />
        <Rect
          fill={wrenColors.gold}
          height={10}
          opacity={0.78}
          width={9}
          x={233}
          y={85}
        />
        <Rect
          fill={wrenColors.gold}
          height={8}
          opacity={0.6}
          width={8}
          x={251}
          y={83}
        />
        <Path
          d="M273 105h25m-12 0V68m-15 12h30m-15-12-15 12 15 12 15-12Z"
          fill="none"
          stroke={wrenColors.border}
          strokeWidth={3}
        />
        <Circle cx={286} cy={42} fill={wrenColors.gold} opacity={0.5} r={2} />
        <Circle
          cx={314}
          cy={31}
          fill={wrenColors.moss}
          opacity={0.45}
          r={1.5}
        />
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
    paddingHorizontal: wrenSpace[1],
    paddingTop: wrenSpace[3],
    position: "relative",
  },
  art: {
    bottom: -1,
    height: 64,
    opacity: 0.62,
    position: "absolute",
    right: -12,
    width: 190,
  },
  dusk: {
    bottom: 0,
    left: 0,
    position: "absolute",
    right: 0,
    top: 0,
    zIndex: 0,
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
    fontFamily: wrenFonts.uiSemibold,
    letterSpacing: 0.6,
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
    ...wrenShadows.control,
    ...wrenTactileBevels.neutral,
    alignItems: "center",
    borderRadius: wrenRadii.control,
    justifyContent: "center",
    minHeight: 28,
    minWidth: 40,
    paddingHorizontal: wrenSpace[2],
  },
  unitBadgePressed: {
    ...wrenPressedBevels.neutral,
    backgroundColor: wrenColors.active,
    elevation: 0,
  },
  unitLabel: {
    ...wrenTextStyles.caption,
    color: wrenColors.gold,
    fontFamily: wrenFonts.monoSemibold,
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
