import assert from "node:assert/strict";
import test from "node:test";

import {
  createNavigationSingleFlight,
  navigationLocationKey,
} from "./navigationSingleFlight";

test("blocks rapid double taps from one launcher", () => {
  const gate = createNavigationSingleFlight();
  const owner = {};
  let launches = 0;

  assert.equal(
    gate.run(owner, () => launches++),
    true,
  );
  assert.equal(
    gate.run(owner, () => launches++),
    false,
  );
  assert.equal(launches, 1);
  gate.reset();
});

test("shares one pending flight across independent launchers", () => {
  const gate = createNavigationSingleFlight();
  const firstOwner = {};
  const secondOwner = {};
  let launches = 0;

  assert.equal(
    gate.run(firstOwner, () => launches++),
    true,
  );
  assert.equal(
    gate.run(secondOwner, () => launches++),
    false,
  );
  assert.equal(launches, 1);

  assert.equal(gate.release(firstOwner), true);
  assert.equal(
    gate.run(secondOwner, () => launches++),
    true,
  );
  assert.equal(launches, 2);
  gate.reset();
});

test("does not let an unrelated blur release the active launcher", () => {
  const gate = createNavigationSingleFlight();
  const owner = {};
  const unrelatedOwner = {};

  assert.equal(
    gate.run(owner, () => undefined),
    true,
  );
  assert.equal(gate.release(unrelatedOwner), false);
  assert.equal(
    gate.run(unrelatedOwner, () => undefined),
    false,
  );
  assert.equal(gate.release(owner), true);
  assert.equal(
    gate.run(unrelatedOwner, () => undefined),
    true,
  );
  gate.reset();
});

test("reopens after a synchronous navigation failure", () => {
  const gate = createNavigationSingleFlight();
  const owner = {};
  assert.throws(() =>
    gate.run(owner, () => {
      throw new Error("navigation unavailable");
    }),
  );
  assert.equal(
    gate.run(owner, () => undefined),
    true,
  );
  gate.reset();
});

test("only the current flight can complete after fallback or reset", ({
  mock,
}) => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const gate = createNavigationSingleFlight({ recoveryMs: 25 });
  const owner = {};
  let completeFirst: (() => void) | undefined;
  let idle = 0;
  const unsubscribe = gate.subscribeToIdle(() => idle++);
  assert.equal(
    gate.run(owner, (complete) => {
      completeFirst = complete;
    }),
    true,
  );
  assert.equal(
    gate.run(owner, () => undefined),
    false,
  );
  mock.timers.tick(25);
  assert.equal(idle, 1);
  assert.equal(
    gate.run(owner, () => undefined),
    true,
  );
  assert.ok(completeFirst);
  completeFirst();
  assert.equal(
    gate.run(owner, () => undefined),
    false,
  );
  assert.equal(idle, 1);
  gate.reset();
  assert.equal(idle, 2);
  assert.equal(
    gate.run(owner, () => undefined),
    true,
  );
  unsubscribe();
  gate.reset();
  assert.equal(idle, 2);
});

test("location identity tracks parameters independently of object key order", () => {
  const source = navigationLocationKey("/", {
    sheet: "connections",
    accountId: "first",
  });
  const destination = navigationLocationKey("/", {
    accountId: "second",
    sheet: "connections",
  });

  assert.notEqual(source, destination);
  assert.equal(
    source,
    navigationLocationKey("/", { accountId: "first", sheet: "connections" }),
  );
});
