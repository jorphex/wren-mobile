import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("account admissions share the application mutation boundary", () => {
  const secret = readFileSync(
    "src/application/nativeSecretAccounts.ts",
    "utf8",
  );
  const admission = readFileSync(
    "src/application/nativeSecretAccountAdmission.ts",
    "utf8",
  );
  const derivation = readFileSync(
    "src/application/nativeSeedAccountDerivation.ts",
    "utf8",
  );
  const watchAdmission = readFileSync(
    "src/application/watchAccountAdmission.ts",
    "utf8",
  );

  assert.match(secret, /withAccountMutationGate/u);
  assert.match(secret, /mutateNativeSecretAccount/u);
  assert.match(admission, /withAccountMutationGate/u);
  assert.match(derivation, /withAccountMutationGate/u);
  assert.match(watchAdmission, /withAccountMutationGate/u);
  assert.match(watchAdmission, /saveWatchOnlyAccount/u);

  for (const route of ["app/accounts/add-watch.tsx"]) {
    const source = readFileSync(route, "utf8");
    assert.match(source, /admitWatchOnlyAccount/u);
    assert.doesNotMatch(source, /saveWatchOnlyAccount/u);
    assert.doesNotMatch(source, /notifyAccountRegistryChanged/u);
  }
  const onboardingWatch = readFileSync("app/onboarding/watch.tsx", "utf8");
  const onboardingGuard = readFileSync(
    "src/application/onboardingVaultGuard.ts",
    "utf8",
  );
  assert.match(onboardingWatch, /admitOnboardingWatchAccount/u);
  assert.match(onboardingGuard, /withAccountMutationGate/u);
  assert.match(onboardingGuard, /admitWatchOnlyAccount/u);
  assert.match(onboardingGuard, /recoverableVaultIds\.length > 0/u);
});
