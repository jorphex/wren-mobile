const active = new Set<string>();
const listeners = new Set<(operationId: string) => void>();

export function walletConnectSubmissionInProgress(
  operationId: string,
): boolean {
  return active.has(operationId);
}

export function subscribeToWalletConnectSubmissionProgress(
  listener: (operationId: string) => void,
): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function notify(operationId: string): void {
  for (const listener of listeners) {
    try {
      listener(operationId);
    } catch {
      // Presentation must not interrupt submission or other observers.
    }
  }
}

/** Owns the live attempt for one newly signed operation until the outbox settles. */
export function beginWalletConnectSubmission(operationId: string): () => void {
  active.add(operationId);
  notify(operationId);
  return () => {
    if (active.delete(operationId)) notify(operationId);
  };
}
