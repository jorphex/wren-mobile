import type { IncomingErc20RefreshStatus } from "./incomingErc20Activity";

type IncomingScanResult = Exclude<IncomingErc20RefreshStatus, "cancelled">;

/** One scanner flight for the protected app, shared with Activity requests. */
export function createIncomingActivityRefresh(
  scan: (
    signal: AbortSignal,
    selectedOnly: boolean,
  ) => Promise<IncomingErc20RefreshStatus>,
) {
  let accessible = false;
  let clearing = false;
  const listeners = new Set<(status: IncomingScanResult) => void>();
  let flight:
    | {
        controller: AbortController;
        result: Promise<IncomingScanResult | undefined>;
      }
    | undefined;

  const cancel = () => flight?.controller.abort();

  const refresh = (
    selectedOnly = false,
  ): Promise<IncomingScanResult | undefined> => {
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
          status = await scan(signal, selectedOnly);
        } catch {
          status = "unavailable";
        }
        if (signal.aborted || status === "cancelled") return undefined;
        for (const listener of listeners) listener(status);
        return status;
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
    subscribe(listener: (status: IncomingScanResult) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setAccessible(next: boolean) {
      if (accessible === next) return;
      accessible = next;
      if (next) void refresh(true);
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
