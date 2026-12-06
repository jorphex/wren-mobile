import { Stack } from "expo-router";
import type { ComponentProps } from "react";
import { useWrenReducedMotion } from "../design/wren";

/** Consistent pushed-route motion over the single static root WrenBackground. */
export function WrenRouteStack({
  children,
}: Pick<ComponentProps<typeof Stack>, "children">) {
  const reduceMotion = useWrenReducedMotion();
  const routeAnimation = reduceMotion ? "none" : "fade";
  return (
    <Stack
      screenOptions={{
        animation: routeAnimation,
        contentStyle: { backgroundColor: "transparent" },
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
