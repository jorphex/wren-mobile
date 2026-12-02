import {
  createContext,
  type PropsWithChildren,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";
import { AppState } from "react-native";

import { subscribeToAccountRegistry } from "../application/accountRegistryEvents";
import { subscribeToAssetPortfolioRegistry } from "../application/assetPortfolioRegistryEvents";
import { subscribeToChainRegistry } from "../application/chainRegistry";
import { createIncomingActivityRefresh } from "../application/incomingActivityRefresh";
import { refreshConfiguredIncomingErc20Activity } from "../application/incomingErc20Activity";
import { useAppPrivacyCovered } from "./privacy/AppPrivacyCover";
import { usePublicDatabase } from "./PublicDatabaseProvider";

const IncomingActivityRefreshContext = createContext<
  ReturnType<typeof createIncomingActivityRefresh> | undefined
>(undefined);

export function IncomingActivityRefreshProvider({
  children,
}: PropsWithChildren) {
  const database = usePublicDatabase();
  const covered = useAppPrivacyCovered();
  const [foregroundActivation, setForegroundActivation] = useState(0);
  const incoming = useMemo(
    () =>
      createIncomingActivityRefresh((signal, selectedOnly) =>
        refreshConfiguredIncomingErc20Activity(database, {
          signal,
          selectedOnly,
        }),
      ),
    [database],
  );

  useLayoutEffect(() => {
    const stopAccounts = subscribeToAccountRegistry(incoming.cancel);
    const stopChains = subscribeToChainRegistry(incoming.cancel);
    const stopTokens = subscribeToAssetPortfolioRegistry(incoming.cancel);
    const appState = AppState.addEventListener("change", (state) => {
      if (state === "active") {
        // Recheck the rendered privacy cover before starting foreground work.
        setForegroundActivation((activation) => activation + 1);
      } else {
        incoming.setAccessible(false);
      }
    });
    return () => {
      incoming.setAccessible(false);
      appState.remove();
      stopAccounts();
      stopChains();
      stopTokens();
    };
  }, [incoming]);

  useLayoutEffect(() => {
    incoming.setAccessible(!covered && AppState.currentState === "active");
  }, [covered, foregroundActivation, incoming]);

  return (
    <IncomingActivityRefreshContext.Provider value={incoming}>
      {children}
    </IncomingActivityRefreshContext.Provider>
  );
}

export function useIncomingActivityRefresh() {
  const incoming = useContext(IncomingActivityRefreshContext);
  if (!incoming) throw new Error("IncomingActivityRefreshProvider is required");
  return incoming;
}
