import { useCallback, useEffect, useState } from "react";
import type { PropsWithChildren } from "react";
import { useFocusEffect } from "expo-router";
import type { StyleProp, ViewStyle } from "react-native";
import {
  AccessibilityInfo,
  Animated,
  Easing,
  Image,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import Svg, { Defs, RadialGradient, Rect, Stop } from "react-native-svg";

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
 * The ordinary-wallet canvas: desktop Wren's layered charcoal, atmosphere,
 * and fine fixed grain. The raster tile is generated directly from desktop
 * Wren's stitched SVG turbulence because native SVG filters vary by platform.
 */
export function WrenBackground({
  children,
  contentStyle,
  motionSeed = 0,
  style,
  testID,
  variant = "account",
}: WrenBackgroundProps) {
  const { height, width } = useWindowDimensions();
  const [transition] = useState(() => new Animated.Value(1));
  const [contentTransition] = useState(() => new Animated.Value(1));
  const [reduceMotion, setReduceMotion] = useState<boolean | null>(null);
  const dashboard = variant === "dashboard";
  const horizontalShift = ((Math.abs(motionSeed) % 3) - 1) * width * 0.1;
  const verticalShift = ((Math.abs(motionSeed + 1) % 3) - 1) * height * 0.045;
  const mossX = width * (dashboard ? 0.98 : 0.02) + horizontalShift;
  const brassX = width * (dashboard ? -0.02 : 1.02) - horizontalShift;
  const violetX = width * (dashboard ? 0.88 : 0.12) + horizontalShift * 0.6;
  const mossY = height * -0.08;
  const brassY = height * 0.54 + verticalShift;
  const violetY = height * 1.04 - verticalShift;
  const entryX = (motionSeed % 2 === 0 ? -1 : 1) * width * 0.12;
  const entryY = (motionSeed % 3 === 0 ? 1 : -1) * height * 0.035;

  useEffect(() => {
    let active = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((enabled) => {
      if (active) setReduceMotion(enabled);
    });
    const subscription = AccessibilityInfo.addEventListener(
      "reduceMotionChanged",
      setReduceMotion,
    );
    return () => {
      active = false;
      subscription.remove();
    };
  }, []);

  useFocusEffect(
    useCallback(() => {
      transition.stopAnimation();
      contentTransition.stopAnimation();
      if (reduceMotion !== false) {
        transition.setValue(1);
        contentTransition.setValue(1);
        return;
      }
      transition.setValue(0);
      contentTransition.setValue(0.08);
      const animation = Animated.parallel([
        Animated.timing(transition, {
          duration: 560,
          easing: Easing.out(Easing.cubic),
          toValue: 1,
          useNativeDriver: true,
        }),
        Animated.timing(contentTransition, {
          duration: 110,
          easing: Easing.out(Easing.quad),
          toValue: 1,
          useNativeDriver: true,
        }),
      ]);
      animation.start();
      return () => animation.stop();
    }, [contentTransition, reduceMotion, transition]),
  );

  return (
    <View style={[styles.root, style]} testID={testID}>
      <Animated.View
        pointerEvents="none"
        style={[
          StyleSheet.absoluteFill,
          {
            opacity: transition.interpolate({
              inputRange: [0, 1],
              outputRange: [0.42, 1],
            }),
            transform: [
              {
                translateX: transition.interpolate({
                  inputRange: [0, 1],
                  outputRange: [entryX, 0],
                }),
              },
              {
                translateY: transition.interpolate({
                  inputRange: [0, 1],
                  outputRange: [entryY, 0],
                }),
              },
              {
                scale: transition.interpolate({
                  inputRange: [0, 1],
                  outputRange: [1.035, 1],
                }),
              },
            ],
          },
        ]}
      >
        <Svg
          height="100%"
          preserveAspectRatio="none"
          style={StyleSheet.absoluteFill}
          viewBox={`0 0 ${width} ${height}`}
          width="100%"
        >
          <Defs>
            <RadialGradient
              cx={0}
              cy={0}
              gradientTransform={`translate(${mossX} ${mossY}) scale(${width * 0.94} ${height * 0.58})`}
              gradientUnits="userSpaceOnUse"
              id="wren-moss-wash"
              r={1}
            >
              <Stop offset="0" stopColor="#7E9B73" stopOpacity={0.085} />
              <Stop offset="0.7" stopColor="#7E9B73" stopOpacity={0} />
            </RadialGradient>
            <RadialGradient
              cx={0}
              cy={0}
              gradientTransform={`translate(${brassX} ${brassY}) scale(${width * 0.82} ${height * 0.54})`}
              gradientUnits="userSpaceOnUse"
              id="wren-brass-wash"
              r={1}
            >
              <Stop
                offset="0"
                stopColor={wrenColors.gold}
                stopOpacity={0.065}
              />
              <Stop offset="0.72" stopColor={wrenColors.gold} stopOpacity={0} />
            </RadialGradient>
            <RadialGradient
              cx={0}
              cy={0}
              gradientTransform={`translate(${violetX} ${violetY}) scale(${width * 0.72} ${height * 0.42})`}
              gradientUnits="userSpaceOnUse"
              id="wren-violet-wash"
              r={1}
            >
              <Stop offset="0" stopColor="#6F5B7E" stopOpacity={0.045} />
              <Stop offset="0.74" stopColor="#6F5B7E" stopOpacity={0} />
            </RadialGradient>
          </Defs>
          <Rect fill={wrenColors.walletCanvas} height={height} width={width} />
          <Rect fill="url(#wren-moss-wash)" height={height} width={width} />
          <Rect fill="url(#wren-brass-wash)" height={height} width={width} />
          <Rect fill="url(#wren-violet-wash)" height={height} width={width} />
        </Svg>
      </Animated.View>
      <View pointerEvents="none" style={StyleSheet.absoluteFill}>
        <Image resizeMode="repeat" source={grainSource} style={styles.grain} />
      </View>
      <Animated.View
        style={[styles.content, contentStyle, { opacity: contentTransition }]}
      >
        {children}
      </Animated.View>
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
    opacity: 0.34,
    width: "100%",
  },
});
