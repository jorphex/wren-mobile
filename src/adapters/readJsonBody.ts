type BodyFailure = "malformed" | "transport" | "body-too-large";

export function cancelResponseBody(response: Response): void {
  try {
    void response.body?.cancel().catch(() => undefined);
  } catch {
    // A locked body cannot delay settlement.
  }
}

function readChunk(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  signal: AbortSignal,
): Promise<ReadableStreamReadResult<Uint8Array>> {
  let onAbort: () => void;
  const pending = new Promise<ReadableStreamReadResult<Uint8Array>>(
    (resolve, reject) => {
      onAbort = () => reject(new Error("Response body read aborted"));
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
      void reader.read().then(resolve, reject);
    },
  );
  return pending.finally(() => signal.removeEventListener("abort", onAbort));
}

export async function readJsonBody(
  response: Response,
  controller: AbortController,
  maximumBytes: number,
  fail: (code: BodyFailure) => never,
): Promise<unknown> {
  const reader = response.body?.getReader();
  if (reader === undefined) return fail("malformed");
  const chunks: Uint8Array[] = [];
  let size = 0;
  let complete = false;
  try {
    for (;;) {
      const next = await readChunk(reader, controller.signal).catch(() =>
        fail("transport"),
      );
      if (next.done) {
        complete = true;
        break;
      }
      if (!(next.value instanceof Uint8Array)) return fail("malformed");
      size += next.value.byteLength;
      if (size > maximumBytes) {
        controller.abort();
        return fail("body-too-large");
      }
      chunks.push(next.value);
    }
  } finally {
    // Cancellation must settle even when a reader's pending read never does.
    try {
      if (!complete) void reader.cancel().catch(() => undefined);
    } catch {
      // Best effort.
    }
    try {
      reader.releaseLock();
    } catch {
      // Best effort.
    }
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return fail("malformed");
  }
}
