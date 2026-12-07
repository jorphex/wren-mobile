import type { PropsWithChildren } from "react";
import type { StyleProp, ViewStyle } from "react-native";
import { Image, StyleSheet, View } from "react-native";

import { wrenColors } from "../design/wren";

export type WrenBackgroundProps = PropsWithChildren<{
  style?: StyleProp<ViewStyle>;
  contentStyle?: StyleProp<ViewStyle>;
  testID?: string;
}>;

/**
 * Perch's near-black canvas rendered from one pre-dithered dusk-garden bitmap
 * (Desktop's #070907 base, plum/moss corner glows, and film grain) to avoid
 * 8-bit gradient banding and per-frame GPU/SVG compositing cost.
 */
export function WrenBackground({
  children,
  contentStyle,
  style,
  testID,
}: WrenBackgroundProps) {
  return (
    <View style={[styles.root, style]} testID={testID}>
      <Image
        accessibilityElementsHidden
        accessibilityIgnoresInvertColors
        fadeDuration={0}
        importantForAccessibility="no"
        resizeMode="cover"
        source={wrenCanvas}
        style={styles.backdrop}
      />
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
  backdrop: {
    height: "100%",
    left: 0,
    position: "absolute",
    top: 0,
    width: "100%",
  },
  content: {
    flex: 1,
  },
});

const wrenCanvas = require("../../assets/wren-canvas.png") as number;
