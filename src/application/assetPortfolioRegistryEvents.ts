import { createListenerSet } from "../domain/listenerSet";

const events = createListenerSet();

/** Signals that local token composition changed; consumers re-read SQLite. */
export function subscribeToAssetPortfolioRegistry(
  listener: () => void,
): () => void {
  return events.subscribe(listener);
}

export function notifyAssetPortfolioRegistryChanged(): void {
  events.notify();
}
