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

    assert.match(
      welcome,
      /label=\{recoverable \? "Continue setup" : "Set up Wren"\}/u,
    );
    assert.match(welcome, /navigateOnce\("\/onboarding\/start"\)/u);
    assert.match(welcome, /label="Watch an address"/u);
    assert.doesNotMatch(welcome, /OnboardingStartScreen/u);
    assert.doesNotMatch(welcome, /scroll=\{false\}/u);
    assert.match(welcome, /actionShelf=/u);
    assert.match(welcome, /useWindowDimensions\(\)/u);
    assert.match(welcome, /const compactHeight = height <= 600/u);
    assert.match(welcome, /<WrenMark accessibilityLabel="Wren" size=\{40\}/u);
    assert.doesNotMatch(start, /setTimeout/u);
    assert.doesNotMatch(start, /router\.(?:push|navigate)/u);
    assert.match(start, /router\.replace\("\/onboarding"\)/u);
    assert.match(start, /navigateOnce\("\/onboarding\/watch"\)/u);
    assert.match(start, /createPrivateKeyAccount/u);
    assert.match(start, /importPrivateKeyAccount/u);
    assert.match(start, /importKeystoreAccount/u);
    assert.match(start, /recoverInterruptedSecretAccount/u);
    assert.match(start, /vault\.recoverableVaultIds\[0\]/u);
    assert.match(start, /Continue wallet setup/u);
    assert.ok(
      start.indexOf("{admissionPending ? (") <
        start.indexOf("{recoverableVaultId ? ("),
    );
    assert.match(start, /Boolean\(recoverableVaultId\)/u);
    assert.match(start, /vault\.status\.canImportKeystore/u);
    assert.match(start, /Continue without an account/u);
    assert.match(start, /title="Create recovery phrase"/u);
    assert.match(start, /title="Import recovery phrase"/u);
    assert.match(start, /title="Watch an address"/u);
    assert.match(
      start,
      /label=\{moreWaysVisible \? "Hide other ways" : "More ways"\}/u,
    );
    assert.match(start, /\{moreWaysVisible \? \(/u);
    assert.ok(
      start.indexOf('title="Create recovery phrase"') <
        start.indexOf('title="Create private key"'),
    );
    assert.doesNotMatch(start, /<AccountSetupGroup title="Import existing"/u);
    assert.doesNotMatch(start, /entryTarget/u);
    assert.match(watch, /admitOnboardingWatchAccount/u);
    assert.doesNotMatch(watch, /saveWatchOnlyAccount/u);
    assert.match(watch, /completeOnboardingAfterVaultReconciliation/u);
    assert.match(watch, /if \(recoveryRequired\)/u);
    assert.match(start, /completeOnboardingAfterVaultReconciliation/u);
    assert.match(welcome, /useVaultLifecycle/u);
  });

  test("Android back cannot leave an in-flight onboarding mutation", () => {
    const start = readFileSync("app/onboarding/start.tsx", "utf8");
    const watch = readFileSync("app/onboarding/watch.tsx", "utf8");
    for (const route of [start, watch]) {
      assert.match(route, /navigation\.addListener\("beforeRemove"/u);
      assert.match(route, /pending\.current \|\| busy/u);
      assert.match(route, /event\.preventDefault\(\)/u);
      assert.match(route, /allowNavigation\.current/u);
    }
    assert.match(watch, /resolver\.current\?\.abort\(\)/u);
  });
});
