import type { PropsWithChildren } from "react";
import type { StyleProp, ViewStyle } from "react-native";
import { Image, StyleSheet, View } from "react-native";
import Svg, { Defs, RadialGradient, Rect, Stop } from "react-native-svg";

import {
  wrenBevels,
  wrenColors,
  wrenRadii,
  wrenShadows,
  wrenSpace,
} from "../design/wren";

const FILM_WIDTH = 760;
const FILM_HEIGHT = 840;
const filmCrops = [
  { left: -70, top: -120 },
  { left: -260, top: -470 },
  { left: -300, top: -610 },
  { left: -80, top: -510 },
  { left: -360, top: -110 },
  { left: -330, top: -610 },
] as const;

export type WrenFilmFrameProps = PropsWithChildren<{
  /** Chooses a deterministic crop from one shared Wren film. */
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
  const crop = filmCrops[Math.abs(seed) % filmCrops.length] ?? filmCrops[0];
  const suffix = Math.abs(seed) % filmCrops.length;
  return (
    <View style={[styles.frame, style]} testID={testID}>
      <View pointerEvents="none" style={styles.filmClip}>
        <View style={[styles.film, { left: crop.left, top: crop.top }]}>
          <Svg
            height={FILM_HEIGHT}
            preserveAspectRatio="none"
            viewBox={`0 0 ${FILM_WIDTH} ${FILM_HEIGHT}`}
            width={FILM_WIDTH}
          >
            <Defs>
              <RadialGradient
                gradientTransform="translate(140 120) scale(310 230)"
                gradientUnits="userSpaceOnUse"
                id={`wren-film-moss-${suffix}`}
                r={1}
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
                gradientTransform="translate(600 390) scale(290 205)"
                gradientUnits="userSpaceOnUse"
                id={`wren-film-gold-${suffix}`}
                r={1}
              >
                <Stop
                  offset="0"
                  stopColor={wrenColors.gold}
                  stopOpacity={0.095}
                />
                <Stop
                  offset="0.74"
                  stopColor={wrenColors.gold}
                  stopOpacity={0}
                />
              </RadialGradient>
              <RadialGradient
                gradientTransform="translate(260 730) scale(280 195)"
                gradientUnits="userSpaceOnUse"
                id={`wren-film-violet-${suffix}`}
                r={1}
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
            </Defs>
            <Rect
              fill={`url(#wren-film-moss-${suffix})`}
              height={FILM_HEIGHT}
              width={FILM_WIDTH}
            />
            <Rect
              fill={`url(#wren-film-gold-${suffix})`}
              height={FILM_HEIGHT}
              width={FILM_WIDTH}
            />
            <Rect
              fill={`url(#wren-film-violet-${suffix})`}
              height={FILM_HEIGHT}
              width={FILM_WIDTH}
            />
          </Svg>
          <Image
            resizeMode="repeat"
            source={grainSource}
            style={styles.grain}
          />
        </View>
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

const grainSource = require("../../assets/wren-grain.png") as number;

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
  film: {
    height: FILM_HEIGHT,
    position: "absolute",
    width: FILM_WIDTH,
  },
  grain: {
    left: 0,
    position: "absolute",
    top: 0,
    height: FILM_HEIGHT,
    opacity: 0.32,
    width: FILM_WIDTH,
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
