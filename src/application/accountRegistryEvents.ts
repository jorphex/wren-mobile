import { createListenerSet } from "../domain/listenerSet";

export type AccountRegistryListener = () => void;

const events = createListenerSet();

export function subscribeToAccountRegistry(
  listener: AccountRegistryListener,
): () => void {
  return events.subscribe(listener);
}

export function notifyAccountRegistryChanged(): void {
  events.notify();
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
