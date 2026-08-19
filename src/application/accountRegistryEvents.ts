export type AccountRegistryListener = () => void;

const listeners = new Set<AccountRegistryListener>();

export function subscribeToAccountRegistry(
  listener: AccountRegistryListener,
): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function notifyAccountRegistryChanged(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // One mounted consumer cannot prevent another from withdrawing stale state.
    }
  }
}
