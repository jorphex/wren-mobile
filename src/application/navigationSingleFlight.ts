export interface NavigationSingleFlight {
  readonly run: (navigate: () => void) => boolean;
  readonly reset: () => void;
}

/**
 * Prevents two rapid presses from pushing the same destination twice. The
 * owning route resets the gate only when it receives focus again.
 */
export function createNavigationSingleFlight(): NavigationSingleFlight {
  let pending = false;
  return Object.freeze({
    run(navigate: () => void) {
      if (pending) return false;
      pending = true;
      try {
        navigate();
        return true;
      } catch (error) {
        pending = false;
        throw error;
      }
    },
    reset() {
      pending = false;
    },
  });
}
