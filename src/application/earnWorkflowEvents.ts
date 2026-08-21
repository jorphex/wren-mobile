export type EarnWorkflowListener = () => void;

const listeners = new Set<EarnWorkflowListener>();

/**
 * Process-local wake-up only. Durable workflow/outbox rows remain the sole
 * recovery authority; listeners receive no transaction or signing material.
 */
export function subscribeToEarnWorkflowChanges(
  listener: EarnWorkflowListener,
): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function notifyEarnWorkflowChanged(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // One mounted recovery observer cannot block another presentation view.
    }
  }
}
