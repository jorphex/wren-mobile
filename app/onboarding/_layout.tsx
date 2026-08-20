import { Stack, useLocalSearchParams } from "expo-router";

import { parseOnboardingRouteParams } from "../../src/application/onboardingRoute";
import { WrenScreen } from "../../src/components/WrenScreen";
import { WrenStateView } from "../../src/components/WrenStateView";
import { useSingleNavigation } from "../../src/components/useSingleNavigation";

export default function OnboardingLayout() {
  const params = useLocalSearchParams();
  const navigateOnce = useSingleNavigation();
  try {
    parseOnboardingRouteParams(params);
  } catch {
    return (
      <WrenScreen scroll={false} title="Link unavailable">
        <WrenStateView
          icon="alert"
          kind="error"
          message="This onboarding link is not supported. Open Wren normally to continue."
          actionLabel="Start over"
          onAction={() => navigateOnce("/onboarding")}
          title="Start over"
        />
      </WrenScreen>
    );
  }
  return <Stack screenOptions={{ headerShown: false }} />;
}
