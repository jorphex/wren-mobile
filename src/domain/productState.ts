export type ProductOnboardingState = "fresh" | "complete";

/**
 * Public, installation-scoped product state. It deliberately contains no
 * account, review, signing, vault, or navigation authority.
 */
export type ProductState = Readonly<{
  onboarding: ProductOnboardingState;
  completedAt: number | null;
}>;

export function createFreshProductState(): ProductState {
  return Object.freeze({ onboarding: "fresh", completedAt: null });
}

export function completeProductOnboarding(completedAt: unknown): ProductState {
  if (!isPositiveSafeInteger(completedAt)) {
    throw new Error("Invalid product onboarding completion time");
  }
  return Object.freeze({ onboarding: "complete", completedAt });
}

export function revalidateProductState(candidate: unknown): ProductState {
  if (!isRecord(candidate)) throw new Error("Invalid persisted product state");
  const keys = Object.keys(candidate).sort();
  if (
    keys.length !== 2 ||
    keys[0] !== "completedAt" ||
    keys[1] !== "onboarding"
  ) {
    throw new Error("Invalid persisted product state");
  }
  if (candidate.onboarding === "fresh" && candidate.completedAt === null) {
    return createFreshProductState();
  }
  if (candidate.onboarding === "complete") {
    return completeProductOnboarding(candidate.completedAt);
  }
  throw new Error("Invalid persisted product state");
}

function isRecord(candidate: unknown): candidate is Record<string, unknown> {
  return typeof candidate === "object" && candidate !== null;
}

function isPositiveSafeInteger(candidate: unknown): candidate is number {
  return (
    typeof candidate === "number" &&
    Number.isSafeInteger(candidate) &&
    candidate > 0
  );
}
