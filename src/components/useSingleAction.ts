import { useFocusEffect } from "expo-router";
import { useCallback, useMemo, useRef } from "react";

import { navigationSingleFlight } from "../application/navigationSingleFlight";

type SingleAction = () => void | Promise<void>;

/**
 * Uses the shared launch fence for local sheets and system launchers. Release
 * a sheet flight from its `Modal.onShow`, rather than when the sheet closes,
 * so legitimate actions inside an admitted sheet can start their own flight.
 */
export function useSingleAction() {
  const owner = useRef({});
  const release = useCallback(
    () => navigationSingleFlight.release(owner.current),
    [],
  );

  useFocusEffect(
    useCallback(() => {
      return () => {
        release();
      };
    }, [release]),
  );

  const run = useCallback(
    (action: SingleAction) =>
      navigationSingleFlight.run(owner.current, (complete) => {
        const result = action();
        if (result) void result.then(complete, complete);
      }),
    [],
  );

  return useMemo(() => ({ release, run }) as const, [release, run]);
}
