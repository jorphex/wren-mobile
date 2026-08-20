import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { AppState } from "react-native";

import { getNavigationSingleFlight } from "../application/navigationSingleFlight";

type SingleAction = () => void | Promise<void>;

/**
 * Uses the shared launch fence for local sheets and system launchers. Release
 * a sheet flight from its `Modal.onShow`, rather than when the sheet closes,
 * so legitimate actions inside an admitted sheet can start their own flight.
 */
export function useSingleAction() {
  const owner = useRef({});
  const gate = getNavigationSingleFlight();

  useFocusEffect(
    useCallback(() => {
      const currentOwner = owner.current;
      return () => {
        gate.release(currentOwner);
      };
    }, [gate]),
  );

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (nextState) => {
      if (nextState !== "active") gate.reset();
    });
    return () => subscription.remove();
  }, [gate]);

  const release = useCallback(() => gate.release(owner.current), [gate]);
  const run = useCallback(
    (action: SingleAction) =>
      gate.run(owner.current, () => {
        const result = action();
        if (result && typeof result.then === "function") {
          void result.then(release, release);
        }
      }),
    [gate, release],
  );

  return useMemo(() => ({ release, run }) as const, [release, run]);
}
