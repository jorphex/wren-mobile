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
 * Perch's warm near-black canvas carries one restrained top fade and a static
 * low-opacity grain. Both layers are presentation-only and never animate.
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
        colors={["rgba(19, 26, 21, 0.5)", "rgba(19, 26, 21, 0)"]}
        end={{ x: 0.5, y: 1 }}
        pointerEvents="none"
        start={{ x: 0.5, y: 0 }}
        style={styles.topFade}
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
  topFade: {
    height: 150,
    left: 0,
    position: "absolute",
    right: 0,
    top: 0,
  },
  grain: {
    bottom: 0,
    left: 0,
    opacity: 0.035,
    position: "absolute",
    right: 0,
    top: 0,
  },
});

const wrenGrain = require("../../assets/wren-grain.png") as number;
