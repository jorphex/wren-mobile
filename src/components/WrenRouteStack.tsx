import { Stack } from "expo-router";
import type { ComponentProps } from "react";

/** Consistent pushed-route stack over the single static root WrenBackground. */
export function WrenRouteStack({
  children,
}: Pick<ComponentProps<typeof Stack>, "children">) {
  return (
    <Stack
      screenOptions={{
        animation: "none",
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
