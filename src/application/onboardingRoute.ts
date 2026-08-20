export type OnboardingRouteParams = Readonly<Record<never, never>>;

/** Onboarding receives no ambient route/search data. */
export function parseOnboardingRouteParams(
  candidate: Readonly<Record<string, string | readonly string[] | undefined>>,
): OnboardingRouteParams {
  if (Object.keys(candidate).length !== 0) {
    throw new Error("Onboarding link contains unsupported parameters");
  }
  return Object.freeze({});
}
