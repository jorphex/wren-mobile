export type NavigationSingleFlightOwner = object;

export interface NavigationSingleFlight {
  /**
   * Starts an action only when no other forward navigation or sheet launch is
   * already in flight. The owner releases it when its destination is admitted,
   * dismissed, or loses focus.
   */
  readonly run: (
    owner: NavigationSingleFlightOwner,
    navigate: () => void,
  ) => boolean;
  /** Releases a flight only when it belongs to this owner. */
  readonly release: (owner: NavigationSingleFlightOwner) => boolean;
  /** Releases a pending flight after an app-wide lifecycle interruption. */
  readonly reset: () => void;
}

export interface NavigationSingleFlightOptions {
  /**
   * Router actions return void, so a no-op action has no completion signal.
   * This bounded fallback keeps such an action from wedging future input.
   */
  readonly recoveryMs?: number;
}

const DEFAULT_RECOVERY_MS = 5_000;

/**
 * Serializes forward navigation and sheet launches. This is deliberately not
 * persisted: a restored/deep-linked route must never inherit stale input
 * state from a previous process.
 */
export function createNavigationSingleFlight(
  options: NavigationSingleFlightOptions = {},
): NavigationSingleFlight {
  const recoveryMs = options.recoveryMs ?? DEFAULT_RECOVERY_MS;
  let pendingOwner: NavigationSingleFlightOwner | undefined;
  let recoveryTimer: ReturnType<typeof setTimeout> | undefined;

  const clearRecoveryTimer = () => {
    if (recoveryTimer === undefined) return;
    clearTimeout(recoveryTimer);
    recoveryTimer = undefined;
  };

  const release = (owner: NavigationSingleFlightOwner) => {
    if (pendingOwner !== owner) return false;
    clearRecoveryTimer();
    pendingOwner = undefined;
    return true;
  };

  return Object.freeze({
    run(owner: NavigationSingleFlightOwner, navigate: () => void) {
      if (pendingOwner !== undefined) return false;
      pendingOwner = owner;
      recoveryTimer = setTimeout(() => {
        release(owner);
      }, recoveryMs);
      try {
        navigate();
        return true;
      } catch (error) {
        release(owner);
        throw error;
      }
    },
    release,
    reset() {
      clearRecoveryTimer();
      pendingOwner = undefined;
    },
  });
}

const globalNavigationSingleFlight = createNavigationSingleFlight();

/** All mounted navigation and sheet launchers share one process-local fence. */
export function getNavigationSingleFlight(): NavigationSingleFlight {
  return globalNavigationSingleFlight;
}
