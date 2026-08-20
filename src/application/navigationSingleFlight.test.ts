import assert from "node:assert/strict";
import test from "node:test";

import { createNavigationSingleFlight } from "./navigationSingleFlight";

test("allows one navigation until the owning route receives focus again", () => {
  const gate = createNavigationSingleFlight();
  let pushes = 0;

  assert.equal(
    gate.run(() => pushes++),
    true,
  );
  assert.equal(
    gate.run(() => pushes++),
    false,
  );
  assert.equal(pushes, 1);

  gate.reset();
  assert.equal(
    gate.run(() => pushes++),
    true,
  );
  assert.equal(pushes, 2);
});

test("reopens after a synchronous navigation failure", () => {
  const gate = createNavigationSingleFlight();
  assert.throws(() =>
    gate.run(() => {
      throw new Error("navigation unavailable");
    }),
  );
  assert.equal(
    gate.run(() => undefined),
    true,
  );
});
