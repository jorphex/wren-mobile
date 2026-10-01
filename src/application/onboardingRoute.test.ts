import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { parseOnboardingRouteParams } from "./onboardingRoute";

describe("onboarding route parameters", () => {
  test("allows only the empty parameter set", () => {
    assert.deepEqual(parseOnboardingRouteParams({}), {});
    assert.throws(() => parseOnboardingRouteParams({ review: "resume" }));
    assert.throws(() => parseOnboardingRouteParams({ signer: ["one"] }));
  });
});
