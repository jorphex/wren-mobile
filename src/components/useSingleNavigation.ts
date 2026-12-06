import {
  useGlobalSearchParams,
  usePathname,
  useRouter,
  type Href,
} from "expo-router";
import { useCallback, useEffect, useRef } from "react";

import {
  navigationLocationKey,
  navigationSingleFlight,
} from "../application/navigationSingleFlight";

/** Pushes one forward destination through the app-wide launch fence. */
export function useSingleNavigation() {
  const router = useRouter();
  const pathname = usePathname();
  const globalParams = useGlobalSearchParams();
  const locationKey = navigationLocationKey(pathname, globalParams);
  const owner = useRef({});
  const launchedFromLocation = useRef<string | undefined>(undefined);

  useEffect(() => {
    if (
      launchedFromLocation.current !== undefined &&
      launchedFromLocation.current !== locationKey
    ) {
      launchedFromLocation.current = undefined;
      navigationSingleFlight.release(owner.current);
    }
  }, [locationKey]);

  useEffect(() => {
    const currentOwner = owner.current;
    return () => {
      launchedFromLocation.current = undefined;
      navigationSingleFlight.release(currentOwner);
    };
  }, []);

  return useCallback(
    (href: Href, options?: Readonly<{ readonly replace?: boolean }>) =>
      navigationSingleFlight.run(owner.current, () => {
        launchedFromLocation.current = locationKey;
        if (options?.replace) router.replace(href);
        else router.push(href);
      }),
    [locationKey, router],
  );
}
