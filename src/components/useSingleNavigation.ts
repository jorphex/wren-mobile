import {
  useGlobalSearchParams,
  usePathname,
  useRouter,
  type Href,
} from "expo-router";
import { useCallback, useEffect, useRef } from "react";
import { AppState } from "react-native";

import {
  getNavigationSingleFlight,
  navigationLocationKey,
} from "../application/navigationSingleFlight";

/** Runs a forward Router action through the app-wide launch fence. */
export function useSingleNavigation() {
  const router = useRouter();
  const pathname = usePathname();
  const globalParams = useGlobalSearchParams();
  const locationKey = navigationLocationKey(pathname, globalParams);
  const owner = useRef({});
  const launchedFromLocation = useRef<string | undefined>(undefined);
  const gate = getNavigationSingleFlight();

  useEffect(() => {
    if (
      launchedFromLocation.current !== undefined &&
      launchedFromLocation.current !== locationKey
    ) {
      launchedFromLocation.current = undefined;
      gate.release(owner.current);
    }
  }, [gate, locationKey]);

  useEffect(() => {
    const currentOwner = owner.current;
    return () => {
      launchedFromLocation.current = undefined;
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
        launchedFromLocation.current = locationKey;
        router.navigate(href);
      }),
    [gate, locationKey, router],
  );
}
