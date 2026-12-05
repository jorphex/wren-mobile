export interface ListenerSet<Args extends unknown[] = []> {
  subscribe(listener: (...args: Args) => void): () => void;
  notify(...args: Args): void;
}

export function createListenerSet<
  Args extends unknown[] = [],
>(): ListenerSet<Args> {
  const listeners = new Set<(...args: Args) => void>();
  return Object.freeze({
    subscribe(listener: (...args: Args) => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    notify(...args: Args): void {
      for (const listener of listeners) {
        try {
          listener(...args);
        } catch {
          // One listener failure must not block other observers.
        }
      }
    },
  });
}
