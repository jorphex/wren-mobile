import { Stack } from "expo-router";

import { useWrenReducedMotion, wrenColors } from "../design/wren";

/** Consistent pushed-route motion and canvas for every nested product stack. */
export function WrenRouteStack() {
  const reduceMotion = useWrenReducedMotion();
  return (
    <Stack
      screenOptions={{
        animation: reduceMotion ? "none" : "fade",
        contentStyle: { backgroundColor: wrenColors.walletCanvas },
        freezeOnBlur: true,
        headerShown: false,
      }}
    />
  );
}
