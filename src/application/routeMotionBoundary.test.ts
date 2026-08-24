import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("all nested product stacks share reduced-motion-aware route presentation", () => {
  const stack = readFileSync("src/components/WrenRouteStack.tsx", "utf8");
  assert.match(stack, /useWrenReducedMotion/u);
  assert.match(stack, /reduceMotion \? "none" : "fade"/u);
  assert.doesNotMatch(stack, /slide_from_right/u);
  assert.match(stack, /animation: routeAnimation/u);
  assert.match(stack, /freezeOnBlur: true/u);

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

test("the root stack freezes blurred screens and route failures do not impersonate database failures", () => {
  const root = readFileSync("app/_layout.tsx", "utf8");
  assert.match(
    root,
    /SystemUI\.setBackgroundColorAsync\(wrenColors\.walletCanvas\)/u,
  );
  assert.match(root, /animation: routeAnimation/u);
  assert.match(root, /reduceMotion \? "none" : "fade"/u);
  assert.match(
    root,
    /root: \{ backgroundColor: wrenColors\.walletCanvas, flex: 1 \}/u,
  );
  assert.match(root, /freezeOnBlur: true/u);
  assert.match(root, /class ProductRuntimeBoundary/u);
  assert.match(root, /This screen stopped unexpectedly\./u);
  assert.match(root, /title="Wren could not continue"/u);
  assert.match(
    root,
    /class BootstrapBoundary[\s\S]*Wren could not open local data/u,
  );
});
