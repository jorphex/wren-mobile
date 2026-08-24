import type { PropsWithChildren } from "react";
import type { StyleProp, ViewStyle } from "react-native";
import { StyleSheet, View } from "react-native";
import Svg, {
  Circle,
  Defs,
  Pattern,
  RadialGradient,
  Rect,
  Stop,
} from "react-native-svg";

import {
  wrenBevels,
  wrenColors,
  wrenRadii,
  wrenShadows,
  wrenSpace,
} from "../design/wren";

const filmSnapshots = [
  { gold: [78, 42], moss: [18, 16], violet: [34, 84] },
  { gold: [26, 78], moss: [74, 20], violet: [88, 68] },
  { gold: [82, 74], moss: [36, 24], violet: [12, 62] },
  { gold: [16, 46], moss: [68, 82], violet: [82, 18] },
  { gold: [54, 16], moss: [12, 72], violet: [76, 66] },
  { gold: [88, 52], moss: [42, 86], violet: [18, 24] },
] as const;

export type WrenFilmFrameProps = PropsWithChildren<{
  /** Chooses a deterministic snapshot from one shared Wren film. */
  readonly seed?: number;
  readonly style?: StyleProp<ViewStyle>;
  readonly contentStyle?: StyleProp<ViewStyle>;
  readonly testID?: string;
}>;

/** A restrained film frame around one related group; never an interaction by itself. */
export function WrenFilmFrame({
  children,
  contentStyle,
  seed = 0,
  style,
  testID,
}: WrenFilmFrameProps) {
  const suffix = Math.abs(seed) % filmSnapshots.length;
  const snapshot = filmSnapshots[suffix] ?? filmSnapshots[0];
  return (
    <View style={[styles.frame, style]} testID={testID}>
      <View pointerEvents="none" style={styles.filmClip}>
        <Svg
          height="100%"
          preserveAspectRatio="none"
          viewBox="0 0 100 100"
          width="100%"
        >
          <Defs>
            <RadialGradient
              cx={`${snapshot.moss[0]}%`}
              cy={`${snapshot.moss[1]}%`}
              id={`wren-film-moss-${suffix}`}
              r="68%"
            >
              <Stop
                offset="0"
                stopColor={wrenColors.filmMoss}
                stopOpacity={0.12}
              />
              <Stop
                offset="0.72"
                stopColor={wrenColors.filmMoss}
                stopOpacity={0}
              />
            </RadialGradient>
            <RadialGradient
              cx={`${snapshot.gold[0]}%`}
              cy={`${snapshot.gold[1]}%`}
              id={`wren-film-gold-${suffix}`}
              r="64%"
            >
              <Stop
                offset="0"
                stopColor={wrenColors.gold}
                stopOpacity={0.095}
              />
              <Stop offset="0.74" stopColor={wrenColors.gold} stopOpacity={0} />
            </RadialGradient>
            <RadialGradient
              cx={`${snapshot.violet[0]}%`}
              cy={`${snapshot.violet[1]}%`}
              id={`wren-film-violet-${suffix}`}
              r="62%"
            >
              <Stop
                offset="0"
                stopColor={wrenColors.filmViolet}
                stopOpacity={0.075}
              />
              <Stop
                offset="0.76"
                stopColor={wrenColors.filmViolet}
                stopOpacity={0}
              />
            </RadialGradient>
            <Pattern
              height="7"
              id={`wren-film-grain-${suffix}`}
              patternUnits="userSpaceOnUse"
              width="7"
            >
              <Circle
                cx="1"
                cy="2"
                fill={wrenColors.textPrimary}
                opacity={0.07}
                r="0.3"
              />
              <Circle
                cx="5"
                cy="1"
                fill={wrenColors.textPrimary}
                opacity={0.045}
                r="0.24"
              />
              <Circle
                cx="3"
                cy="6"
                fill={wrenColors.textPrimary}
                opacity={0.055}
                r="0.22"
              />
              <Circle
                cx="6"
                cy="4"
                fill={wrenColors.textInverse}
                opacity={0.05}
                r="0.28"
              />
            </Pattern>
          </Defs>
          <Rect
            fill={`url(#wren-film-moss-${suffix})`}
            height="100"
            width="100"
          />
          <Rect
            fill={`url(#wren-film-gold-${suffix})`}
            height="100"
            width="100"
          />
          <Rect
            fill={`url(#wren-film-violet-${suffix})`}
            height="100"
            width="100"
          />
          <Rect
            fill={`url(#wren-film-grain-${suffix})`}
            height="100"
            width="100"
          />
        </Svg>
      </View>
      <View style={[styles.frameContent, contentStyle]}>{children}</View>
    </View>
  );
}

export type WrenSunkenWellProps = PropsWithChildren<{
  readonly style?: StyleProp<ViewStyle>;
  readonly testID?: string;
}>;

/** Dark inset boundary used inside a film frame for related rows or controls. */
export function WrenSunkenWell({
  children,
  style,
  testID,
}: WrenSunkenWellProps) {
  return (
    <View style={[styles.sunken, style]} testID={testID}>
      {children}
    </View>
  );
}

export type WrenIconWellProps = PropsWithChildren<{
  readonly compact?: boolean;
  readonly style?: StyleProp<ViewStyle>;
}>;

/** Consistent inset slot that optically normalizes icons and token artwork. */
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
    borderRadius: wrenRadii.control,
    borderWidth: 1,
    overflow: "hidden",
    padding: wrenSpace[1],
  },
  filmClip: {
    bottom: 0,
    left: 0,
    overflow: "hidden",
    position: "absolute",
    right: 0,
    top: 0,
  },
  frameContent: { zIndex: 1 },
  sunken: {
    ...wrenBevels.sunken,
    overflow: "hidden",
  },
  iconWell: {
    ...wrenBevels.sunken,
    alignItems: "center",
    height: 42,
    justifyContent: "center",
    width: 42,
  },
  iconWellCompact: {
    height: 34,
    width: 34,
  },
});
