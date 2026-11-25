import type { SQLiteDatabase } from "expo-sqlite";
import { useEffect } from "react";
import { AppState } from "react-native";

import { usePublicDatabase } from "./PublicDatabaseProvider";
import { nativeVault } from "../adapters/nativeVault/vault";
import { RpcRouter } from "../adapters/rpc/router";
import { listEarnWorkflowReconciliationCandidates } from "../adapters/sqlite/earnWorkflowOperations";
import { listSweepReconciliationCandidates } from "../adapters/sqlite/sweepOperations";
import { subscribeToEarnWorkflowChanges } from "../application/earnWorkflowEvents";
import { recoverEarnWorkflowForegroundReceipts } from "../application/earnWorkflowRecovery";
import { recoverAdmittedSweepOperations } from "../application/sweepRecovery";
import type { EvmChainConfig } from "../domain/chain";

const POLL_INTERVAL_MS = 15_000;
const MAX_FOCUSED_POLLS = 8;

function createRpc(chain: EvmChainConfig): RpcRouter {
  return new RpcRouter({ chainId: chain.id, endpoints: chain.rpcEndpoints });
}

async function recoverEarn(database: SQLiteDatabase, signal: AbortSignal) {
  const status = await nativeVault.getStatus();
  if (
    !status.qualificationBuild ||
    !status.canExecuteEarnWorkflow ||
    signal.aborted
  )
    return false;
  await recoverEarnWorkflowForegroundReceipts({
    database,
    signal,
    nowMs: Date.now,
    createRpc,
  });
  return true;
}

async function recoverSweep(database: SQLiteDatabase, signal: AbortSignal) {
  const status = await nativeVault.getStatus();
  if (!status.qualificationBuild || !status.canSignSweepCall || signal.aborted)
    return false;
  await recoverAdmittedSweepOperations({
    database,
    signal,
    nowMs: Date.now,
    createRpc,
  });
  return true;
}

/** Foreground receipt settlement is independent of startup and signing. */
export function ReceiptRecoveryMonitor() {
  const database = usePublicDatabase();
  useReceiptRecovery(
    database,
    recoverEarn,
    listEarnWorkflowReconciliationCandidates,
    subscribeToEarnWorkflowChanges,
  );
  useReceiptRecovery(database, recoverSweep, listSweepReconciliationCandidates);
  return null;
}

function useReceiptRecovery(
  database: SQLiteDatabase,
  recover: (database: SQLiteDatabase, signal: AbortSignal) => Promise<boolean>,
  listPending: (database: SQLiteDatabase) => Promise<readonly unknown[]>,
  subscribe?: (wake: () => void) => () => void,
) {
  useEffect(() => {
    let active: AbortController | undefined;
    let queued = false;
    let pollBudget = MAX_FOCUSED_POLLS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = async () => {
      if (AppState.currentState !== "active") return;
      if (active) {
        queued = true;
        return;
      }
      const controller = new AbortController();
      active = controller;
      try {
        const admitted = await recover(database, controller.signal);
        if (
          admitted &&
          !controller.signal.aborted &&
          pollBudget > 0 &&
          (await listPending(database)).length > 0 &&
          !controller.signal.aborted
        ) {
          clearTimeout(timer);
          timer = setTimeout(() => {
            pollBudget -= 1;
            void run();
          }, POLL_INTERVAL_MS);
        }
      } catch {
        // A later foreground activation or work signal can retry.
      } finally {
        active = undefined;
        if (queued) {
          queued = false;
          void run();
        }
      }
    };
    const wake = () => {
      clearTimeout(timer);
      pollBudget = MAX_FOCUSED_POLLS;
      void run();
    };
    const stop = () => {
      clearTimeout(timer);
      queued = false;
      active?.abort();
    };
    const unsubscribe = subscribe?.(wake);
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") wake();
      else stop();
    });
    wake();
    return () => {
      unsubscribe?.();
      subscription.remove();
      stop();
    };
  }, [database, recover, listPending, subscribe]);
}
