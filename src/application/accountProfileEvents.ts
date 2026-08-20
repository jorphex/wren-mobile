export type AccountProfileListener = () => void;

const listeners = new Set<AccountProfileListener>();

/**
 * Presentation-only account profile changes deliberately do not refresh the
 * account registry. The registry owns selected-account authority; labels do
 * not.
 */
export function subscribeToAccountProfiles(
  listener: AccountProfileListener,
): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function notifyAccountProfilesChanged(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // A single view must not prevent other label projections from updating.
    }
  }
}
