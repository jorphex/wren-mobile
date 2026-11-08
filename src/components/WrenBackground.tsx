import { useId, type PropsWithChildren } from "react";
import type { StyleProp, ViewStyle } from "react-native";
import { Image, StyleSheet, View } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import Svg, { Defs, RadialGradient, Rect, Stop } from "react-native-svg";

import { wrenColors } from "../design/wren";

export type WrenBackgroundProps = PropsWithChildren<{
  style?: StyleProp<ViewStyle>;
  contentStyle?: StyleProp<ViewStyle>;
  testID?: string;
}>;

/**
 * Perch's warm near-black canvas carries a bounded dusk-garden atmosphere:
 * warm light above, quiet plum at the top-right, moss at the bottom-left, and
 * one static grain tile. Corner washes fade to transparent at their free
 * edges so their bounded drawing surfaces never show as rectangles.
 */
export function WrenBackground({
  children,
  contentStyle,
  style,
  testID,
}: WrenBackgroundProps) {
  const gradientId = useId();
  return (
    <View style={[styles.root, style]} testID={testID}>
      <LinearGradient
        colors={[
          "rgba(201, 181, 148, 0.10)",
          "rgba(201, 181, 148, 0.025)",
          "rgba(201, 181, 148, 0)",
        ]}
        end={{ x: 0.5, y: 1 }}
        pointerEvents="none"
        start={{ x: 0.5, y: 0 }}
        style={styles.topAtmosphere}
      />
      <View pointerEvents="none" style={styles.plumAtmosphere}>
        <Svg width="100%" height="100%" accessible={false}>
          <Defs>
            <RadialGradient
              id={`${gradientId}-plum`}
              cx="100%"
              cy="0%"
              rx="100%"
              ry="100%"
            >
              <Stop offset="0" stopColor="#5c365c" stopOpacity={0.24} />
              <Stop offset="1" stopColor="#5c365c" stopOpacity={0} />
            </RadialGradient>
          </Defs>
          <Rect width="100%" height="100%" fill={`url(#${gradientId}-plum)`} />
        </Svg>
      </View>
      <View pointerEvents="none" style={styles.mossAtmosphere}>
        <Svg width="100%" height="100%" accessible={false}>
          <Defs>
            <RadialGradient
              id={`${gradientId}-moss`}
              cx="0%"
              cy="100%"
              rx="100%"
              ry="100%"
            >
              <Stop offset="0" stopColor="#2e5844" stopOpacity={0.24} />
              <Stop offset="1" stopColor="#2e5844" stopOpacity={0} />
            </RadialGradient>
          </Defs>
          <Rect width="100%" height="100%" fill={`url(#${gradientId}-moss)`} />
        </Svg>
      </View>
      <View pointerEvents="none" style={styles.grain}>
        <Image
          accessibilityIgnoresInvertColors
          resizeMode="repeat"
          source={wrenGrain}
          style={StyleSheet.absoluteFill}
        />
      </View>
      <View style={[styles.content, contentStyle]}>{children}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    backgroundColor: wrenColors.walletCanvas,
    flex: 1,
    overflow: "hidden",
  },
  content: {
    flex: 1,
  },
  topAtmosphere: {
    height: 280,
    left: 0,
    position: "absolute",
    right: 0,
    top: 0,
  },
  plumAtmosphere: {
    height: 240,
    position: "absolute",
    right: 0,
    top: 0,
    width: "68%",
  },
  mossAtmosphere: {
    bottom: 0,
    height: 260,
    left: 0,
    position: "absolute",
    width: "72%",
  },
  grain: {
    bottom: 0,
    left: 0,
    mixBlendMode: "overlay",
    position: "absolute",
    right: 0,
    top: 0,
  },
});

const wrenGrain = require("../../assets/wren-grain.png") as number;
