import type { RpcPort } from "../ports/rpc";

export function safeClose(
  session: { readonly close: () => void } | undefined,
): void {
  try {
    session?.close();
  } catch {
    // Cleanup cannot change already validated evidence or mask the primary result.
  }
}

export function safeCancel(
  rpc: { readonly cancelPending: () => void } | undefined,
): void {
  try {
    rpc?.cancelPending();
  } catch {
    // Cancellation is best-effort; callers enforce the abort fence independently.
  }
}

export function bindRpcCancellation(
  rpc: RpcPort,
  signal: AbortSignal,
): () => void {
  const cancel = () => safeCancel(rpc);
  signal.addEventListener("abort", cancel, { once: true });
  if (signal.aborted) cancel();
  return () => signal.removeEventListener("abort", cancel);
}
