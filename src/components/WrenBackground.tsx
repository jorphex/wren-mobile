import type { PropsWithChildren } from "react";
import type { StyleProp, ViewStyle } from "react-native";
import { Image, StyleSheet, View } from "react-native";
import { LinearGradient } from "expo-linear-gradient";

import { wrenColors } from "../design/wren";

export type WrenBackgroundProps = PropsWithChildren<{
  style?: StyleProp<ViewStyle>;
  contentStyle?: StyleProp<ViewStyle>;
  testID?: string;
}>;

/**
 * Perch's warm near-black canvas carries a bounded dusk-garden atmosphere:
 * warm light above, quiet plum at the top-right, moss at the bottom-left, and
 * one static grain tile. The gradients never span more of the route than the
 * glow they represent, keeping transitions cheap and the center legible.
 */
export function WrenBackground({
  children,
  contentStyle,
  style,
  testID,
}: WrenBackgroundProps) {
  return (
    <View style={[styles.root, style]} testID={testID}>
      <LinearGradient
        colors={[
          "rgba(201, 181, 148, 0.09)",
          "rgba(201, 181, 148, 0.025)",
          "rgba(201, 181, 148, 0)",
        ]}
        end={{ x: 0.5, y: 1 }}
        pointerEvents="none"
        start={{ x: 0.5, y: 0 }}
        style={styles.topAtmosphere}
      />
      <LinearGradient
        colors={["rgba(92, 54, 92, 0.1)", "rgba(92, 54, 92, 0)"]}
        end={{ x: 0, y: 1 }}
        pointerEvents="none"
        start={{ x: 1, y: 0 }}
        style={styles.plumAtmosphere}
      />
      <LinearGradient
        colors={["rgba(46, 88, 68, 0.12)", "rgba(46, 88, 68, 0)"]}
        end={{ x: 1, y: 0 }}
        pointerEvents="none"
        start={{ x: 0, y: 1 }}
        style={styles.mossAtmosphere}
      />
      <View style={[styles.content, contentStyle]}>{children}</View>
      <View pointerEvents="none" style={styles.grain}>
        <Image
          accessibilityIgnoresInvertColors
          resizeMode="repeat"
          source={wrenGrain}
          style={StyleSheet.absoluteFill}
        />
      </View>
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
    opacity: 0.045,
    position: "absolute",
    right: 0,
    top: 0,
  },
});

const wrenGrain = require("../../assets/wren-grain.png") as number;
