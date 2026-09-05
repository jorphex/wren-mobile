import { useCallback, useEffect, useRef } from "react";
import { AccessibilityInfo, AppState, findNodeHandle } from "react-native";

type FocusTarget = unknown;

/**
 * Schedules an accessibility focus change only while the caller is mounted
 * and Wren is foregrounded. It is intentionally presentation-only: callers
 * remain responsible for cancelling sensitive work on lifecycle changes.
 */
export function useWrenAccessibilityFocus() {
  const mounted = useRef(true);
  const frame = useRef<number | null>(null);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      frame.current = null;
    };
  }, []);

  return useCallback((target: FocusTarget, announcement?: string) => {
    if (!mounted.current || AppState.currentState !== "active") return;
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      if (!mounted.current || AppState.currentState !== "active") return;
      if (
        target === null ||
        target === undefined ||
        (typeof target === "object" &&
          "isConnected" in target &&
          target.isConnected === false)
      )
        return;
      const node = findNodeHandle(target as never);
      if (node !== null) AccessibilityInfo.setAccessibilityFocus(node);
      if (announcement)
        AccessibilityInfo.announceForAccessibility(announcement);
    });
  }, []);
}
