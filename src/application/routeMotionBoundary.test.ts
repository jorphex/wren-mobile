import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("all nested product stacks share reduced-motion-aware route presentation", () => {
  const stack = readFileSync("src/components/WrenRouteStack.tsx", "utf8");
  assert.match(stack, /useWrenReducedMotion/u);
  assert.match(stack, /reduceMotion \? "none" : "fade"/u);
  assert.match(stack, /animation: routeAnimation/u);
  assert.match(stack, /freezeOnBlur: false/u);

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

test("the root stack keeps blurred screens live and route failures do not impersonate database failures", () => {
  const root = readFileSync("app/_layout.tsx", "utf8");
  assert.match(
    root,
    /SystemUI\.setBackgroundColorAsync\(wrenColors\.walletCanvas\)\.catch/u,
  );
  assert.match(root, /animation: routeAnimation/u);
  assert.match(root, /reduceMotion \? "none" : "fade"/u);
  assert.match(
    root,
    /root: \{ backgroundColor: wrenColors\.walletCanvas, flex: 1 \}/u,
  );
  assert.match(root, /freezeOnBlur: false/u);
  assert.match(root, /class ProductRuntimeBoundary/u);
  assert.match(root, /This screen stopped unexpectedly\./u);
  assert.match(root, /title="Wren could not continue"/u);
  assert.match(
    root,
    /class BootstrapBoundary[\s\S]*Wren could not open local data/u,
  );
});

test("focus-scoped reads wait for route presentation and still clean up synchronously", () => {
  const focus = readFileSync("src/components/useWrenFocusEffect.ts", "utf8");
  assert.match(focus, /useFocusEffect/u);
  assert.match(focus, /reduceMotion \? 0 : wrenMotion\.standard/u);
  assert.match(focus, /InteractionManager\.runAfterInteractions/u);
  assert.match(focus, /clearTimeout\(timer\)/u);
  assert.match(focus, /interaction\?\.cancel\(\)/u);
  assert.match(focus, /cleanup\?\.\(\)/u);

  for (const sourcePath of [
    "src/application/useAccountRegistry.ts",
    "src/application/useAccountProfiles.ts",
    "src/application/useChainRegistry.ts",
    "src/application/useActivityDetail.ts",
    "src/application/useActivityTimeline.ts",
    "src/application/useAssetPortfolio.ts",
    "src/application/useAssetPortfolioPrices.ts",
    "src/application/useEnabledAssetPortfolioPrices.ts",
    "src/application/useEnabledAssetPortfolios.ts",
    "src/application/useNativeAssetPrice.ts",
    "src/components/earn/useEarnCatalog.ts",
    "src/components/earn/useEarnPosition.ts",
    "app/accounts/index.tsx",
    "app/assets/manage.tsx",
    "app/contacts/index.tsx",
    "app/networks/index.tsx",
  ]) {
    assert.match(
      readFileSync(sourcePath, "utf8"),
      /useWrenFocusEffect\(/u,
      sourcePath,
    );
  }
});
