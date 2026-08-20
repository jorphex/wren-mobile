import { usePathname, useRouter, type Href } from "expo-router";
import { useCallback, useEffect, useRef } from "react";
import { AppState } from "react-native";

import { getNavigationSingleFlight } from "../application/navigationSingleFlight";

/** Runs a forward Router action through the app-wide launch fence. */
export function useSingleNavigation() {
  const router = useRouter();
  const pathname = usePathname();
  const owner = useRef({});
  const launchedFromPath = useRef<string | undefined>(undefined);
  const gate = getNavigationSingleFlight();

  useEffect(() => {
    if (
      launchedFromPath.current !== undefined &&
      launchedFromPath.current !== pathname
    ) {
      launchedFromPath.current = undefined;
      gate.release(owner.current);
    }
  }, [gate, pathname]);

  useEffect(() => {
    const currentOwner = owner.current;
    return () => {
      launchedFromPath.current = undefined;
      gate.release(currentOwner);
    };
  }, [gate]);

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (nextState) => {
      if (nextState !== "active") gate.reset();
    });
    return () => subscription.remove();
  }, [gate]);

  return useCallback(
    (href: Href) =>
      gate.run(owner.current, () => {
        launchedFromPath.current = pathname;
        router.navigate(href);
      }),
    [gate, pathname, router],
  );
}
