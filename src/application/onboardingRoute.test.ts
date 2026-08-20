import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

import { parseOnboardingRouteParams } from "./onboardingRoute";

describe("onboarding route parameters", () => {
  test("allows only the empty parameter set", () => {
    assert.deepEqual(parseOnboardingRouteParams({}), {});
    assert.throws(() => parseOnboardingRouteParams({ review: "resume" }));
    assert.throws(() => parseOnboardingRouteParams({ signer: ["one"] }));
  });

  test("hands post-onboarding navigation to the stable root coordinator", () => {
    const start = readFileSync("app/onboarding/start.tsx", "utf8");
    const root = readFileSync("app/_layout.tsx", "utf8");

    assert.doesNotMatch(start, /setTimeout/u);
    assert.doesNotMatch(start, /router\.(?:push|replace|navigate)/u);
    assert.match(
      start,
      /entryTarget: addWatchAccount \? "add-watch" : "wallet"/u,
    );
    assert.match(root, /requestAnimationFrame/u);
    assert.match(root, /router\.replace\("\/accounts\/add-watch"\)/u);
  });
});
