import assert from "node:assert/strict";
import test from "node:test";
import { waitForForeground } from "./waitForForeground";

function appState() {
  const listeners = new Set<(next: string) => void>();
  return {
    currentState: "background",
    listeners,
    addEventListener(_event: "change", listener: (next: string) => void) {
      listeners.add(listener);
      return { remove: () => listeners.delete(listener) };
    },
    change(next: string) {
      this.currentState = next;
      for (const listener of listeners) listener(next);
    },
  };
}

test("file return waits for foreground and removes its listener", async () => {
  const state = appState();
  const controller = new AbortController();
  let settled = false;
  const returned = waitForForeground(state, controller.signal).then(
    (result) => {
      settled = true;
      return result;
    },
  );
  state.change("inactive");
  await Promise.resolve();
  assert.equal(settled, false);
  state.change("active");
  assert.equal(await returned, true);
  assert.equal(state.listeners.size, 0);
});

test("leaving the route cancels a file return without awaiting foreground", async () => {
  const state = appState();
  const controller = new AbortController();
  const returned = waitForForeground(state, controller.signal);
  controller.abort();
  assert.equal(await returned, false);
  assert.equal(state.listeners.size, 0);
  state.change("active");
  assert.equal(await waitForForeground(state, controller.signal), false);
  assert.equal(
    await waitForForeground(state, new AbortController().signal),
    true,
  );
});
