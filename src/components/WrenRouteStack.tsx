import { Stack } from "expo-router";
import type { ComponentProps } from "react";
import { useWrenReducedMotion, wrenColors } from "../design/wren";

/** Consistent pushed-route motion and canvas for every nested product stack. */
export function WrenRouteStack({
  children,
}: Pick<ComponentProps<typeof Stack>, "children">) {
  const reduceMotion = useWrenReducedMotion();
  const routeAnimation = reduceMotion ? "none" : "slide_from_right";
  return (
    <Stack
      screenOptions={{
        animation: routeAnimation,
        contentStyle: { backgroundColor: wrenColors.walletCanvas },
        // SDK 57 defaults this to false. Keeping inactive native screens live
        // avoids stale Fabric mount work when a protected flow unwinds several
        // routes after an account or vault is removed.
        freezeOnBlur: false,
        headerShown: false,
      }}
    >
      {children}
    </Stack>
  );
}
