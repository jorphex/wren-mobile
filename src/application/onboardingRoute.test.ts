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
    const watch = readFileSync("app/onboarding/watch.tsx", "utf8");

    assert.doesNotMatch(start, /setTimeout/u);
    assert.doesNotMatch(start, /router\.(?:push|navigate)/u);
    assert.match(start, /router\.replace\("\/onboarding"\)/u);
    assert.match(start, /navigateOnce\("\/onboarding\/watch"\)/u);
    assert.doesNotMatch(start, /entryTarget/u);
    assert.match(watch, /admitWatchOnlyAccount/u);
    assert.doesNotMatch(watch, /saveWatchOnlyAccount/u);
    assert.match(watch, /completeProductOnboarding/u);
  });
});
