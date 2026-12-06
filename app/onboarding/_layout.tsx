import { useLocalSearchParams } from "expo-router";

import { parseOnboardingRouteParams } from "../../src/application/onboardingRoute";
import { WrenScreen } from "../../src/components/WrenScreen";
import { WrenRouteStack } from "../../src/components/WrenRouteStack";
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
          message="This link isn’t supported during setup. Start over to continue."
          actionLabel="Start over"
          onAction={() => navigateOnce("/onboarding")}
          title="Unsupported link"
        />
      </WrenScreen>
    );
  }
  return <WrenRouteStack />;
}
