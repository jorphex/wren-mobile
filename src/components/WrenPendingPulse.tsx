import { useEffect, useState, type PropsWithChildren } from "react";
import { Animated } from "react-native";

import { useWrenReducedMotion } from "../design/wren";

/** Briefly draws attention to fresh pending evidence, then settles for reading. */
export function WrenPendingPulse({
  active,
  children,
}: PropsWithChildren<{ active: boolean }>) {
  const reduced = useWrenReducedMotion();
  const [opacity] = useState(() => new Animated.Value(1));
  useEffect(() => {
    opacity.setValue(1);
    if (!active || reduced) return;
    const pulse = Animated.loop(
      Animated.sequence([
        Animated.timing(opacity, {
          toValue: 0.5,
          duration: 650,
          useNativeDriver: true,
        }),
        Animated.timing(opacity, {
          toValue: 1,
          duration: 650,
          useNativeDriver: true,
        }),
      ]),
      { iterations: 3 },
    );
    pulse.start();
    return () => {
      pulse.stop();
      opacity.setValue(1);
    };
  }, [active, opacity, reduced]);
  return <Animated.View style={{ opacity }}>{children}</Animated.View>;
}
