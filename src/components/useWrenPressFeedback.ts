import { useCallback, useEffect, useMemo, useState } from "react";
import { Animated } from "react-native";

import { useWrenReducedMotion, wrenMotion } from "../design/wren";

/**
 * Shared tactile feedback for direct press surfaces.
 *
 * Callers keep their semantic Pressable and apply `style` beside their base
 * geometry. `pressed` intentionally remains available under Reduce Motion so
 * the surface still gives visible feedback without movement.
 */
export function useWrenPressFeedback(disabled = false) {
  const reduceMotion = useWrenReducedMotion();
  const [pressed, setPressed] = useState(false);
  const [progress] = useState(() => new Animated.Value(1));

  const animate = useCallback(
    (toValue: number) => {
      progress.stopAnimation();
      if (reduceMotion) {
        progress.setValue(1);
        return;
      }
      Animated.timing(progress, {
        duration: wrenMotion.fast,
        toValue,
        useNativeDriver: true,
      }).start();
    },
    [progress, reduceMotion],
  );

  const onPressIn = useCallback(() => {
    if (disabled) return;
    setPressed(true);
    animate(0);
  }, [animate, disabled]);

  const onPressOut = useCallback(() => {
    setPressed(false);
    animate(1);
  }, [animate]);

  useEffect(
    () => () => {
      progress.stopAnimation();
    },
    [progress],
  );

  const style = useMemo(
    () =>
      reduceMotion || disabled
        ? undefined
        : {
            opacity: progress.interpolate({
              inputRange: [0, 1],
              outputRange: [0.82, 1],
            }),
            transform: [
              {
                translateY: progress.interpolate({
                  inputRange: [0, 1],
                  outputRange: [1, 0],
                }),
              },
            ],
          },
    [disabled, progress, reduceMotion],
  );

  return { onPressIn, onPressOut, pressed: pressed && !disabled, style };
}
