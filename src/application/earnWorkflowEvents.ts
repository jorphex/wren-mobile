import { createListenerSet } from "../domain/listenerSet";

export type EarnWorkflowListener = () => void;

const events = createListenerSet();

/**
 * Process-local wake-up only. Durable workflow/outbox rows remain the sole
 * recovery authority; listeners receive no transaction or signing material.
 */
export function subscribeToEarnWorkflowChanges(
  listener: EarnWorkflowListener,
): () => void {
  return events.subscribe(listener);
}

export function notifyEarnWorkflowChanged(): void {
  events.notify();
}
