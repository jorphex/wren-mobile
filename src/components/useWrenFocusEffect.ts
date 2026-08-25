import { useFocusEffect } from "expo-router";
import { useCallback } from "react";

import { useWrenReducedMotion, wrenMotion } from "../design/wren";

type FocusEffect = () => void | (() => void);

/**
 * Focus ownership with a presentation-safe start.
 *
 * Native-stack motion does not make route data less current, so database and
 * network refreshes can wait until the short visual transition has finished.
 * Cleanup remains synchronous on blur and cancels work that never started.
 */
export function useWrenFocusEffect(effect: FocusEffect): void {
  const reduceMotion = useWrenReducedMotion();

  useFocusEffect(
    useCallback(() => {
      let active = true;
      let cleanup: void | (() => void);
      let idle: ReturnType<typeof requestIdleCallback> | undefined;
      const timer = setTimeout(
        () => {
          idle = requestIdleCallback(
            () => {
              if (active) cleanup = effect();
            },
            { timeout: wrenMotion.slow },
          );
        },
        reduceMotion ? 0 : wrenMotion.standard,
      );

      return () => {
        active = false;
        clearTimeout(timer);
        if (idle !== undefined) cancelIdleCallback(idle);
        cleanup?.();
      };
    }, [effect, reduceMotion]),
  );
}
