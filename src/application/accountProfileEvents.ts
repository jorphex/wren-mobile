import { createListenerSet } from "../domain/listenerSet";

const events = createListenerSet();

/**
 * Presentation-only account profile changes deliberately do not refresh the
 * account registry. The registry owns selected-account authority; labels do
 * not.
 */
export function subscribeToAccountProfiles(listener: () => void): () => void {
  return events.subscribe(listener);
}

export function notifyAccountProfilesChanged(): void {
  events.notify();
}
