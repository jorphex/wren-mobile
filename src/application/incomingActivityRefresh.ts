import type { IncomingErc20RefreshStatus } from "./incomingErc20Activity";

/** One scanner flight for the protected app, shared with Activity requests. */
export function createIncomingActivityRefresh(
  scan: (signal: AbortSignal) => Promise<IncomingErc20RefreshStatus>,
) {
  let accessible = false;
  let clearing = false;
  let flight:
    | {
        controller: AbortController;
        result: Promise<IncomingErc20RefreshStatus | undefined>;
      }
    | undefined;

  const cancel = () => flight?.controller.abort();

  const refresh = (): Promise<IncomingErc20RefreshStatus | undefined> => {
    if (!accessible || clearing) return Promise.resolve(undefined);
    if (flight && !flight.controller.signal.aborted) return flight.result;

    const controller = new AbortController();
    const { signal } = controller;
    // A new foreground can arrive while the cancelled transport or SQLite
    // transaction is still unwinding.
    const result = Promise.resolve(flight?.result)
      .then(async () => {
        if (signal.aborted) return undefined;
        let status: IncomingErc20RefreshStatus;
        try {
          status = await scan(signal);
        } catch {
          status = "unavailable";
        }
        return signal.aborted || status === "cancelled" ? undefined : status;
      })
      .finally(() => {
        if (flight?.controller === controller) flight = undefined;
      });

    flight = { controller, result };
    return result;
  };

  return {
    cancel,
    refresh,
    setAccessible(next: boolean) {
      if (accessible === next) return;
      accessible = next;
      if (next) void refresh();
      else cancel();
    },
    async clearHistory<T>(clear: () => Promise<T>): Promise<T> {
      clearing = true;
      cancel();
      try {
        // Any already-started transaction must finish before deletion.
        await flight?.result;
        return await clear();
      } finally {
        clearing = false;
      }
    },
  };
}
