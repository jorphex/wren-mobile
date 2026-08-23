import type { PropsWithChildren } from "react";
import type { StyleProp, ViewStyle } from "react-native";
import { Image, StyleSheet, View } from "react-native";

import { wrenColors } from "../design/wren";

export type WrenBackgroundProps = PropsWithChildren<{
  style?: StyleProp<ViewStyle>;
  contentStyle?: StyleProp<ViewStyle>;
  testID?: string;
  /** Mirrors the desktop dashboard or selected-account atmospheric direction. */
  variant?: "account" | "dashboard";
  /** Selects a deterministic wash arrangement for the current route. */
  motionSeed?: number;
}>;

/**
 * The ordinary-wallet canvas stays nearly black and neutral so account data
 * remains quiet. Wren's colored atmosphere belongs to contained film frames,
 * while this shared raster tile supplies only fixed fine grain.
 */
export function WrenBackground({
  children,
  contentStyle,
  style,
  testID,
}: WrenBackgroundProps) {
  return (
    <View style={[styles.root, style]} testID={testID}>
      <View pointerEvents="none" style={StyleSheet.absoluteFill}>
        <Image resizeMode="repeat" source={grainSource} style={styles.grain} />
      </View>
      <View style={[styles.content, contentStyle]}>{children}</View>
    </View>
  );
}

const grainSource = require("../../assets/wren-grain.png") as number;

const styles = StyleSheet.create({
  root: {
    backgroundColor: wrenColors.walletCanvas,
    flex: 1,
    overflow: "hidden",
  },
  content: {
    flex: 1,
  },
  grain: {
    height: "100%",
    opacity: 0.22,
    width: "100%",
  },
});
