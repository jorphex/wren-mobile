/** Wait for a public file handoff to return without weakening app locking. */
export function waitForForeground(
  state: Readonly<{
    readonly currentState: string | null;
    addEventListener(
      event: "change",
      listener: (next: string) => void,
    ): { remove(): void };
  }>,
  signal: AbortSignal,
): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  if (state.currentState === "active") return Promise.resolve(true);
  return new Promise((resolve) => {
    const finish = (active: boolean) => {
      subscription.remove();
      signal.removeEventListener("abort", cancel);
      resolve(active);
    };
    const cancel = () => finish(false);
    const subscription = state.addEventListener("change", (next) => {
      if (next === "active") finish(true);
    });
    signal.addEventListener("abort", cancel, { once: true });
    if (signal.aborted) cancel();
    else if (state.currentState === "active") finish(true);
  });
}
