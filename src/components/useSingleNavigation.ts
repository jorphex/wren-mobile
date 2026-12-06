import { useRouter, type Href } from "expo-router";
import { useCallback, useEffect, useRef } from "react";

import {
  navigationSingleFlight,
  type NavigationSingleFlightOwner,
} from "../application/navigationSingleFlight";

let activeNavigationOwner: NavigationSingleFlightOwner | undefined;

/** Releases only an active route-navigation flight, leaving sheet/action flights intact. */
export function releaseActiveNavigationFlight(): void {
  if (!activeNavigationOwner) return;
  const owner = activeNavigationOwner;
  activeNavigationOwner = undefined;
  navigationSingleFlight.release(owner);
}

/** Pushes one forward destination through the app-wide launch fence. */
export function useSingleNavigation() {
  const router = useRouter();
  const owner = useRef<NavigationSingleFlightOwner>({});

  useEffect(() => {
    const currentOwner = owner.current;
    return () => {
      if (activeNavigationOwner === currentOwner) {
        activeNavigationOwner = undefined;
      }
      navigationSingleFlight.release(currentOwner);
    };
  }, []);

  return useCallback(
    (href: Href, options?: Readonly<{ readonly replace?: boolean }>) =>
      navigationSingleFlight.run(owner.current, () => {
        activeNavigationOwner = owner.current;
        if (options?.replace) router.replace(href);
        else router.push(href);
      }),
    [router],
  );
}
