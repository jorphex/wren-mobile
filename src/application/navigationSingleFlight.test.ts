import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { createNavigationSingleFlight } from "./navigationSingleFlight";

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

test("keeps a delayed flight fenced until the explicit recovery deadline", async () => {
  const gate = createNavigationSingleFlight({ recoveryMs: 25 });
  const firstOwner = {};
  const secondOwner = {};

  assert.equal(
    gate.run(firstOwner, () => undefined),
    true,
  );
  await new Promise<void>((resolve) => setTimeout(resolve, 5));
  assert.equal(
    gate.run(secondOwner, () => undefined),
    false,
  );
  await new Promise<void>((resolve) => setTimeout(resolve, 30));
  assert.equal(
    gate.run(secondOwner, () => undefined),
    true,
  );
  gate.reset();
});

test("recovers after a no-op action and an app-background reset", async () => {
  const gate = createNavigationSingleFlight({ recoveryMs: 0 });
  const firstOwner = {};
  const secondOwner = {};

  assert.equal(
    gate.run(firstOwner, () => undefined),
    true,
  );
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  assert.equal(
    gate.run(secondOwner, () => undefined),
    true,
  );

  gate.reset();
  assert.equal(
    gate.run(firstOwner, () => undefined),
    true,
  );
  gate.reset();
  assert.equal(
    gate.run(secondOwner, () => undefined),
    true,
  );
  gate.reset();
});

test("forward route launchers use the shared path-admission fence", () => {
  const navigationHook = readFileSync(
    "src/components/useSingleNavigation.ts",
    "utf8",
  );
  assert.match(navigationHook, /usePathname/u);
  assert.match(navigationHook, /launchedFromPath\.current !== pathname/u);
  assert.doesNotMatch(navigationHook, /useFocusEffect/u);

  const routeSources = readdirSync("app", {
    recursive: true,
    withFileTypes: true,
  })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".tsx"))
    .map((entry) => readFileSync(join(entry.parentPath, entry.name), "utf8"))
    .join("\n");
  assert.doesNotMatch(routeSources, /router\.(?:push|navigate)\(/u);
  assert.doesNotMatch(routeSources, /<Link\s+href=/u);
});
