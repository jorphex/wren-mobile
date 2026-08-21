import { useSQLiteContext } from "expo-sqlite";
import { useEffect, useRef } from "react";
import { AppState } from "react-native";

import { nativeVault } from "../../adapters/nativeVault/vault";
import { RpcRouter } from "../../adapters/rpc/router";
import { listEarnWorkflowReconciliationCandidates } from "../../adapters/sqlite/earnWorkflowOperations";
import { subscribeToEarnWorkflowChanges } from "../../application/earnWorkflowEvents";
import { recoverEarnWorkflowForegroundReceipts } from "../../application/earnWorkflowRecovery";

const POLL_INTERVAL_MS = 15_000;
const MAX_FOCUSED_POLLS = 8;

/**
 * Foreground-safe receipt recovery for already-submitted Earn outbox rows. All
 * restart-only mutation completed during database initialization, so this can
 * never interrupt a review, signed payload, or live submission.
 */
export function EarnWorkflowRecoveryMonitor() {
  const database = useSQLiteContext();
  const active = useRef<AbortController | undefined>(undefined);

  useEffect(() => {
    let queued = false;
    let pollBudget = MAX_FOCUSED_POLLS;
    let pollTimer: ReturnType<typeof setTimeout> | undefined;
    const clearPoll = () => {
      if (pollTimer === undefined) return;
      clearTimeout(pollTimer);
      pollTimer = undefined;
    };
    const run = () => {
      if (AppState.currentState !== "active") return;
      if (active.current) {
        queued = true;
        return;
      }
      const controller = new AbortController();
      active.current = controller;
      void (async () => {
        try {
          const status = await nativeVault.getStatus();
          if (
            status.qualificationBuild !== true ||
            status.canExecuteEarnWorkflow !== true ||
            controller.signal.aborted
          )
            return;
          await recoverEarnWorkflowForegroundReceipts({
            database,
            signal: controller.signal,
            nowMs: Date.now,
            createRpc: (chain) =>
              new RpcRouter({
                chainId: chain.id,
                endpoints: chain.rpcEndpoints,
              }),
          });
          if (
            !controller.signal.aborted &&
            pollBudget > 0 &&
            (await listEarnWorkflowReconciliationCandidates(database)).length >
              0
          ) {
            clearPoll();
            pollTimer = setTimeout(() => {
              pollTimer = undefined;
              pollBudget -= 1;
              run();
            }, POLL_INTERVAL_MS);
          }
        } catch {
          // The shell stays usable. A signal, bounded poll, or later foreground
          // activation can retry; no wallet authority is held here.
        } finally {
          if (active.current === controller) active.current = undefined;
          if (queued && AppState.currentState === "active") {
            queued = false;
            run();
          }
        }
      })();
    };
    const wake = () => {
      clearPoll();
      pollBudget = MAX_FOCUSED_POLLS;
      run();
    };
    wake();
    const unsubscribe = subscribeToEarnWorkflowChanges(wake);
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") {
        clearPoll();
        queued = false;
        active.current?.abort();
      } else wake();
    });
    return () => {
      unsubscribe();
      subscription.remove();
      clearPoll();
      queued = false;
      active.current?.abort();
      active.current = undefined;
    };
  }, [database]);

  return null;
}
