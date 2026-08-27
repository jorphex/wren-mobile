import { useCallback, useEffect, useState } from "react";
import { AppState } from "react-native";
import type { SQLiteDatabase } from "expo-sqlite";

import { readPersistedVaultReconciliationSnapshot } from "./nativeSecretAccountAdmission";
import { nativeAuthorityCoordinator } from "./nativeSecretAccounts";
import type { VaultStatus } from "../ports/vault";
import {
  isProtectedNativePresentationActive,
  waitForProtectedNativePresentations,
} from "../adapters/nativeVault/nativePresentation";

type VaultLifecycleState =
  | { readonly phase: "starting"; readonly status?: never }
  | {
      readonly phase: "ready";
      readonly status: VaultStatus;
      readonly recoverableVaultIds: readonly string[];
      readonly pendingBackupVaultIds: readonly string[];
    }
  | { readonly phase: "error"; readonly status?: never };

export function useVaultLifecycle(database: SQLiteDatabase) {
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<VaultLifecycleState>({
    phase: "starting",
  });

  const refresh = useCallback(() => {
    setRevision((current) => current + 1);
  }, []);

  useEffect(() => {
    let mounted = true;
    let foreground = AppState.currentState === "active";
    let generation = 0;

    const canPublish = (candidateGeneration: number) =>
      mounted && foreground && candidateGeneration === generation;

    const load = (withdrawReadyState: boolean) => {
      const loadGeneration = ++generation;
      if (withdrawReadyState) setState({ phase: "starting" });

      void (async () => {
        const coordinated = await nativeAuthorityCoordinator.reconcileIfCurrent(
          () => readPersistedVaultReconciliationSnapshot(database),
        );
        if (coordinated.outcome === "stale" || !canPublish(loadGeneration))
          return;
        const reconciliation = coordinated.reconciliation;
        if (!canPublish(loadGeneration)) return;
        const status = await nativeAuthorityCoordinator.statusIfCurrent(
          coordinated.epoch,
        );
        if (!status) return;
        if (!canPublish(loadGeneration)) return;
        setState({
          phase: "ready",
          status,
          recoverableVaultIds: reconciliation.recoverableVaultIds,
          pendingBackupVaultIds: reconciliation.pendingBackupVaultIds,
        });
      })().catch(() => {
        if (canPublish(loadGeneration)) setState({ phase: "error" });
      });
    };

    if (foreground) {
      load(false);
    }

    const authoritySubscription = nativeAuthorityCoordinator.subscribeStatus(
      () => {
        if (foreground && !isProtectedNativePresentationActive()) load(true);
      },
    );

    const subscription = AppState.addEventListener("change", (nextState) => {
      if (nextState === "active") {
        foreground = true;
        if (isProtectedNativePresentationActive()) {
          const resumeGeneration = ++generation;
          void waitForProtectedNativePresentations().then((shouldRefresh) => {
            if (
              shouldRefresh &&
              mounted &&
              foreground &&
              resumeGeneration === generation
            ) {
              load(true);
            }
          });
          return;
        }
        load(true);
        return;
      }

      foreground = false;
      if (isProtectedNativePresentationActive()) {
        // The native presenter owns lifecycle cancellation and authority while
        // its dialog or system authentication UI is active. Re-locking here
        // would interrupt that exact review and clear its admission snapshot.
        generation += 1;
        return;
      }
      const lockGeneration = ++generation;
      setState({ phase: "starting" });
      const lock = nativeAuthorityCoordinator.lockForLifecycle();
      void lock.catch(() => {
        if (mounted && !foreground && lockGeneration === generation) {
          setState({ phase: "error" });
        }
      });
    });

    return () => {
      mounted = false;
      generation += 1;
      authoritySubscription();
      subscription.remove();
    };
  }, [database, revision]);

  return Object.freeze({ ...state, refresh });
}
