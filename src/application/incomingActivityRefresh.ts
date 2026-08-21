/**
 * Serializes route-owned incoming Activity scans. A new request withdraws the
 * prior generation immediately, then waits for its transport work to settle
 * before starting. That avoids both duplicate scans and late persistence after
 * a route has blurred.
 */
export function createIncomingActivityRefresh(
  scan: (signal: AbortSignal) => Promise<void>,
) {
  let generation = 0;
  let controller: AbortController | undefined;
  let queued: Promise<boolean> = Promise.resolve(true);

  const cancel = () => {
    generation += 1;
    controller?.abort();
    controller = undefined;
  };

  const refresh = (): Promise<boolean> => {
    const requestGeneration = ++generation;
    controller?.abort();
    const prior = queued;
    const next = prior
      .catch(() => false)
      .then(async () => {
        if (requestGeneration !== generation) return false;
        const nextController = new AbortController();
        controller = nextController;
        try {
          await scan(nextController.signal);
        } catch {
          // The scanner is best-effort; an active route still reloads its
          // local timeline after a failed attempt.
        } finally {
          if (controller === nextController) controller = undefined;
        }
        return (
          requestGeneration === generation && !nextController.signal.aborted
        );
      });
    queued = next;
    return next;
  };

  return { cancel, refresh };
}
