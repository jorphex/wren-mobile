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

/** Holds one presentation refresh until a native action and route transition settle. */
export function createDeferredAccountRegistryNotification(): Readonly<{
  defer(): void;
  flush(): void;
}> {
  let pending = false;
  return Object.freeze({
    defer() {
      pending = true;
    },
    flush() {
      if (!pending) return;
      pending = false;
      notifyAccountRegistryChanged();
    },
  });
}
