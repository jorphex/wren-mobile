import { useEffect, useRef, useState } from "react";
import { AppState } from "react-native";

import { usePublicDatabase } from "./PublicDatabaseProvider";
import { nativeAuthorityCoordinator } from "../application/nativeSecretAccounts";
import { settlePendingAccountActivation } from "../application/pendingAccountActivation";
import { readAccountRegistry } from "../application/accountRegistry";
import { CoalescingTask } from "../application/coalescingTask";
import { useWalletConnectContext } from "./walletConnect/WalletConnectProvider";

/** Retries a crash-surviving public activation intent whenever Wren returns foreground. */
export function PendingAccountActivationMonitor() {
  const database = usePublicDatabase();
  const { authority, controller: walletConnect } = useWalletConnectContext();
  const mounted = useRef(false);
  const [task] = useState(() => new CoalescingTask(async () => undefined));

  useEffect(() => {
    mounted.current = true;
    const subscription = AppState.addEventListener("change", (nextState) => {
      if (nextState === "active") task.trigger();
    });
    return () => {
      mounted.current = false;
      subscription.remove();
    };
  }, [task]);

  useEffect(() => {
    task.update(async () => {
      if (!mounted.current || AppState.currentState !== "active") return;
      const registry = await readAccountRegistry(database);
      if (!mounted.current || AppState.currentState !== "active") return;
      if (
        authority.account?.id !== registry.selected?.id ||
        (walletConnect.state.status !== "ready" &&
          walletConnect.state.status !== "disabled")
      ) {
        return;
      }
      await settlePendingAccountActivation(
        database,
        nativeAuthorityCoordinator,
        walletConnect.withdrawAllSessionsForCurrentAccount,
        walletConnect.restoreCurrentAccount,
      );
    });
    task.trigger();
  }, [authority, database, task, walletConnect]);

  return null;
}
