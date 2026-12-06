import { createListenerSet } from "../domain/listenerSet";

const events = createListenerSet();

/**
 * Process-local wake-up only. Durable workflow/outbox rows remain the sole
 * recovery authority; listeners receive no transaction or signing material.
 */
export function subscribeToEarnWorkflowChanges(
  listener: () => void,
): () => void {
  return events.subscribe(listener);
}

export function notifyEarnWorkflowChanged(): void {
  events.notify();
}
