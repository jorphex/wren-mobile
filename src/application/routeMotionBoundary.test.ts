import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("all nested product stacks share reduced-motion-aware route presentation", () => {
  const stack = readFileSync("src/components/WrenRouteStack.tsx", "utf8");
  assert.match(stack, /useWrenReducedMotion/u);
  assert.match(
    stack,
    /animation: reduceMotion \? "none" : "slide_from_right"/u,
  );

  for (const route of [
    "accounts",
    "activity",
    "assets",
    "earn",
    "onboarding",
    "settings",
    "vaults",
  ]) {
    const source = readFileSync(`app/${route}/_layout.tsx`, "utf8");
    assert.match(source, /<WrenRouteStack \/>/u, route);
    assert.doesNotMatch(source, /<Stack/u, route);
  }
});
