import { useFocusEffect, useRouter, type Href } from "expo-router";
import { useCallback, useRef } from "react";

import {
  createNavigationSingleFlight,
  type NavigationSingleFlight,
} from "../application/navigationSingleFlight";

export function useSingleNavigation() {
  const router = useRouter();
  const gate = useRef<NavigationSingleFlight | undefined>(undefined);
  gate.current ??= createNavigationSingleFlight();

  useFocusEffect(
    useCallback(() => {
      gate.current?.reset();
    }, []),
  );

  return useCallback(
    (href: Href) => gate.current?.run(() => router.navigate(href)) ?? false,
    [router],
  );
}
