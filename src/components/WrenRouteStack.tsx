import { Stack } from "expo-router";
import { Platform } from "react-native";

import { useWrenReducedMotion, wrenColors } from "../design/wren";

/** Consistent pushed-route motion and canvas for every nested product stack. */
export function WrenRouteStack() {
  const reduceMotion = useWrenReducedMotion();
  const routeAnimation = reduceMotion
    ? "none"
    : Platform.OS === "android"
      ? "slide_from_right"
      : "fade";
  return (
    <Stack
      screenOptions={{
        animation: routeAnimation,
        contentStyle: { backgroundColor: wrenColors.walletCanvas },
        freezeOnBlur: true,
        headerShown: false,
      }}
    />
  );
}
