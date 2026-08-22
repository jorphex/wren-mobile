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
    const welcome = readFileSync("app/onboarding/index.tsx", "utf8");
    const start = readFileSync("app/onboarding/start.tsx", "utf8");
    const watch = readFileSync("app/onboarding/watch.tsx", "utf8");

    assert.match(welcome, /<OnboardingStartScreen welcome/u);
    assert.doesNotMatch(welcome, /Get started/u);
    assert.doesNotMatch(start, /setTimeout/u);
    assert.doesNotMatch(start, /router\.(?:push|navigate)/u);
    assert.match(start, /router\.replace\("\/onboarding"\)/u);
    assert.match(start, /navigateOnce\("\/onboarding\/watch"\)/u);
    assert.match(start, /createPrivateKeyAccount/u);
    assert.match(start, /importPrivateKeyAccount/u);
    assert.match(start, /importKeystoreAccount/u);
    assert.match(start, /vault\.status\.canImportKeystore/u);
    assert.match(start, /Continue without an account/u);
    assert.doesNotMatch(start, /entryTarget/u);
    assert.match(watch, /admitWatchOnlyAccount/u);
    assert.doesNotMatch(watch, /saveWatchOnlyAccount/u);
    assert.match(watch, /completeProductOnboarding/u);
  });
});
