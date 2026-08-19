export interface AssetPortfolioLifecycleSource {
  readonly readCurrentState: () => string;
  readonly subscribe: (listener: (state: string) => void) => () => void;
}

export interface AssetPortfolioLifecycleHandlers {
  readonly onActive: () => void;
  readonly onInactive: () => void;
}

export interface AssetPortfolioLifecycleRegistration {
  readonly sample: () => void;
  readonly remove: () => void;
}

/**
 * Installs foreground observation before the caller samples current state.
 * Events delivered in that interval win over a stale current-state sample.
 */
export function installAssetPortfolioLifecycle(
  source: AssetPortfolioLifecycleSource,
  handlers: AssetPortfolioLifecycleHandlers,
): AssetPortfolioLifecycleRegistration {
  let installing = true;
  let removed = false;
  let pendingState: string | undefined;

  const dispatch = (state: string) => {
    if (state === "active") handlers.onActive();
    else handlers.onInactive();
  };

  const unsubscribe = source.subscribe((state) => {
    if (removed) return;
    if (installing) {
      pendingState = state;
      return;
    }
    dispatch(state);
  });

  return Object.freeze({
    sample() {
      if (!installing || removed) return;
      const sampledState = source.readCurrentState();
      installing = false;
      dispatch(pendingState ?? sampledState);
      pendingState = undefined;
    },
    remove() {
      if (removed) return;
      removed = true;
      pendingState = undefined;
      unsubscribe();
    },
  });
}
