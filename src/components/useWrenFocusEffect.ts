import { useFocusEffect } from "expo-router";
import { useCallback } from "react";
import { InteractionManager } from "react-native";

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
      let interaction: ReturnType<
        typeof InteractionManager.runAfterInteractions
      >;
      const timer = setTimeout(
        () => {
          interaction = InteractionManager.runAfterInteractions(() => {
            if (active) cleanup = effect();
          });
        },
        reduceMotion ? 0 : wrenMotion.standard,
      );

      return () => {
        active = false;
        clearTimeout(timer);
        interaction?.cancel();
        cleanup?.();
      };
    }, [effect, reduceMotion]),
  );
}
