import { useRouter, type Href } from "expo-router";
import { useCallback, useEffect, useRef } from "react";

import { navigationSingleFlight } from "../application/navigationSingleFlight";

/** Pushes one forward destination through the app-wide launch fence. */
export function useSingleNavigation() {
  const router = useRouter();
  const owner = useRef({});

  useEffect(() => {
    const currentOwner = owner.current;
    return () => {
      navigationSingleFlight.release(currentOwner);
    };
  }, []);

  return useCallback(
    (href: Href, options?: Readonly<{ readonly replace?: boolean }>) =>
      navigationSingleFlight.run(owner.current, () => {
        if (options?.replace) router.replace(href);
        else router.push(href);
      }),
    [router],
  );
}
