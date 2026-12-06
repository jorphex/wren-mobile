import { useRouter } from "expo-router";

import { WrenScreen } from "../../src/components/WrenScreen";
import { useSingleNavigation } from "../../src/components/useSingleNavigation";
import {
  ConnectedSessions,
  useWalletConnectDisconnect,
  WalletConnectDisconnectReview,
} from "../../src/components/walletConnect/ConnectedSessions";
import { useWalletConnectContext } from "../../src/components/walletConnect/WalletConnectProvider";

export default function ConnectedAppsScreen() {
  const router = useRouter();
  const navigateOnce = useSingleNavigation();
  const { configuredChains, controller, signingAccountPresent } =
    useWalletConnectContext();
  const disconnect = useWalletConnectDisconnect(controller);

  return (
    <>
      <WrenScreen
        backLabel="Control"
        onBack={() =>
          router.canGoBack() ? router.back() : router.replace("/control")
        }
        title="Connected apps"
      >
        <ConnectedSessions
          {...disconnect.sessionProps}
          configuredChains={configuredChains}
          controller={controller}
          onConnect={() => {
            navigateOnce({
              pathname: "/",
              params: { sheet: "walletconnect" },
            });
          }}
          signingAccountPresent={signingAccountPresent}
        />
      </WrenScreen>
      <WalletConnectDisconnectReview {...disconnect.reviewProps} />
    </>
  );
}
