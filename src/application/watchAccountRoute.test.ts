import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("both Watch routes provide live ENS feedback and one-action admission", () => {
  for (const route of [
    "app/accounts/add-watch.tsx",
    "app/onboarding/watch.tsx",
  ]) {
    const source = readFileSync(route, "utf8");
    assert.match(source, /useLiveEnsResolution/u);
    assert.match(
      source,
      /<EnsResolutionFeedback resolution=\{displayedEns\} \/>/u,
    );
    assert.match(source, /resolveWatchAccountInput/u);
    assert.match(source, /reResolveEnsObservation/u);
    assert.match(source, /comparison\.kind === "changed"/u);
    assert.match(source, /ENS resolved differently/u);
    assert.match(source, /admitWatchOnlyAccount/u);
    assert.doesNotMatch(source, /saveWatchOnlyAccount/u);
    assert.doesNotMatch(source, /setAddress\(observation\.address\)/u);
    assert.doesNotMatch(source, /Review the exact address, then add it/u);
  }
});
