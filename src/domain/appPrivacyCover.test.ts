import assert from "node:assert/strict";
import test from "node:test";

import { revalidateAppPrivacyCoverPreference } from "./appPrivacyCover";

test("app privacy cover accepts only its bounded preference", () => {
  assert.equal(revalidateAppPrivacyCoverPreference("off"), "off");
  assert.equal(revalidateAppPrivacyCoverPreference("on"), "on");
  for (const value of [undefined, true, "hidden", "ON", { preference: "on" }]) {
    assert.throws(() => revalidateAppPrivacyCoverPreference(value));
  }
});
