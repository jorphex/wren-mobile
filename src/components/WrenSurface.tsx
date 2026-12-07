import type { PropsWithChildren } from "react";
import type { StyleProp, ViewStyle } from "react-native";
import { StyleSheet, View } from "react-native";
import { LinearGradient } from "expo-linear-gradient";

import { wrenColors, wrenRadii, wrenShadows } from "../design/wren";

type WrenFilmFrameProps = PropsWithChildren<{
  readonly style?: StyleProp<ViewStyle>;
  readonly contentStyle?: StyleProp<ViewStyle>;
  readonly testID?: string;
}>;

/** Perch's bounded passive card; never an interaction by itself. */
export function WrenFilmFrame({
  children,
  contentStyle,
  style,
  testID,
}: WrenFilmFrameProps) {
  return (
    <View style={[styles.frame, style]} testID={testID}>
      <LinearGradient
        colors={["rgba(242, 244, 239, 0.018)", "rgba(242, 244, 239, 0)"]}
        end={{ x: 0.35, y: 0.46 }}
        pointerEvents="none"
        start={{ x: 0, y: 0 }}
        style={StyleSheet.absoluteFill}
      />
      <View pointerEvents="none" style={styles.specularTop} />
      <View style={[styles.frameContent, contentStyle]}>{children}</View>
    </View>
  );
}

export type WrenSunkenWellProps = PropsWithChildren<{
  readonly style?: StyleProp<ViewStyle>;
  readonly testID?: string;
}>;

/** Optional quiet grouping boundary. Perch ordinary collections do not use it. */
export function WrenSunkenWell({
  children,
  style,
  testID,
}: WrenSunkenWellProps) {
  return (
    <View style={[styles.group, style]} testID={testID}>
      {children}
    </View>
  );
}

export type WrenIconWellProps = PropsWithChildren<{
  readonly compact?: boolean;
  readonly style?: StyleProp<ViewStyle>;
}>;

/** Flat Perch chip that optically normalizes icons and token artwork. */
export function WrenIconWell({
  children,
  compact = false,
  style,
}: WrenIconWellProps) {
  return (
    <View style={[styles.iconWell, compact && styles.iconWellCompact, style]}>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  frame: {
    ...wrenShadows.frame,
    backgroundColor: wrenColors.filmFrame,
    borderColor: wrenColors.filmFrameBorder,
    borderRadius: wrenRadii.emphasized,
    borderWidth: 1,
    overflow: "hidden",
  },
  specularTop: {
    backgroundColor: wrenColors.filmFrameSpecular,
    height: 1,
    left: 0,
    position: "absolute",
    right: 0,
    top: 0,
  },
  frameContent: { zIndex: 1 },
  group: { overflow: "hidden" },
  iconWell: {
    alignItems: "center",
    backgroundColor: wrenColors.elevated,
    borderColor: wrenColors.borderSubtle,
    borderRadius: wrenRadii.icon,
    borderWidth: 1,
    height: 34,
    justifyContent: "center",
    width: 34,
  },
  iconWellCompact: {
    height: 30,
    width: 30,
  },
});
