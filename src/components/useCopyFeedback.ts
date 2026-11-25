import { useCallback, useEffect, useRef, useState } from "react";

import { wrenCopyFeedback } from "./WrenHaptics";

export function useCopyFeedback<T extends string | boolean>(
  durationMs = 1_800,
) {
  const [feedback, setFeedback] = useState<T>();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      clearTimeout(timer.current);
    };
  }, []);

  const show = useCallback(
    (value: T) => {
      if (!mounted.current) return;
      clearTimeout(timer.current);
      wrenCopyFeedback();
      setFeedback(value);
      timer.current = setTimeout(() => setFeedback(undefined), durationMs);
    },
    [durationMs],
  );
  const clear = useCallback(() => {
    clearTimeout(timer.current);
    setFeedback(undefined);
  }, []);
  return [feedback, show, clear] as const;
}
