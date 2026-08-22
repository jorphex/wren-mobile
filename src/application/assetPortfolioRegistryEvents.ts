type Listener = () => void;

const listeners = new Set<Listener>();

/** Signals that local token composition changed; consumers re-read SQLite. */
export function subscribeToAssetPortfolioRegistry(
  listener: Listener,
): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function notifyAssetPortfolioRegistryChanged(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // Registry fan-out cannot turn a committed local token change into a failure.
    }
  }
}
