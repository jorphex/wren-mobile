import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { BOOTSTRAP_WATCHDOG_MS } from "./bootstrapWatchdog";

test("bootstrap watchdog covers font and database startup without cancellation", () => {
  const root = readFileSync("app/_layout.tsx", "utf8");
  const bootstrap = readFileSync("src/application/productBootstrap.ts", "utf8");

  assert.equal(BOOTSTRAP_WATCHDOG_MS, 5_000);
  assert.ok(root.indexOf("setTimeout") < root.indexOf("if (!fontsLoaded)"));
  assert.match(root, /watchdogExpired \|\| splashReleased/u);
  assert.match(
    root,
    /!bootstrapSettled && \(watchdogExpired \|\| splashReleased\)/u,
  );
  assert.doesNotMatch(bootstrap, /Promise\.race/u);
});
