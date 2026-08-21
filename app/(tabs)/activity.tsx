import { useFocusEffect } from "expo-router";
import { useSQLiteContext } from "expo-sqlite";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert } from "react-native";

import {
  archiveActivityOperation,
  clearCompletedActivityHistory,
  listArchivedActivityOperationIds,
  restoreArchivedActivityOperation,
} from "../../src/adapters/sqlite/activityArchive";
import { canClearActivityEntry } from "../../src/application/activityListControls";
import type { ActivityTimelineEntry } from "../../src/application/activityTimeline";
import { useActivityTimeline } from "../../src/application/useActivityTimeline";
import { refreshConfiguredIncomingErc20Activity } from "../../src/application/incomingErc20Activity";
import { createIncomingActivityRefresh } from "../../src/application/incomingActivityRefresh";
import {
  canOfferIdenticalByteRetry,
  canStartIdenticalByteRetry,
  updateCheckedUncertain,
} from "../../src/application/activityRecoveryPolicy";
import { ActivityScreen } from "../../src/components/activity/ActivityScreen";
import { useBalancePrivacyPresentation } from "../../src/components/assets/useBalancePrivacyPresentation";
import { useSingleAction } from "../../src/components/useSingleAction";
import { useSingleNavigation } from "../../src/components/useSingleNavigation";
import {
  reconcileProductionUncertainTransaction,
  retryProductionUncertainTransaction,
  submitProductionSignedTransaction,
} from "../../src/application/transactionExecutionRuntime.native";

type RecoveryAction = "check" | "retry" | "submit";
const NO_BALANCE_PRIVACY_SCOPES = Object.freeze([]);

type RecoveryState = Readonly<{
  action: RecoveryAction;
  operationId: string;
}>;

export default function ActivityRoute() {
  const database = useSQLiteContext();
  const navigateOnce = useSingleNavigation();
  const retryAlert = useSingleAction();
  const archiveAction = useSingleAction();
  const clearAction = useSingleAction();
  const timeline = useActivityTimeline(database);
  const privacy = useBalancePrivacyPresentation(
    database,
    NO_BALANCE_PRIVACY_SCOPES,
  );
  const refreshTimeline = timeline.refresh;
  const mountedRef = useRef(true);
  const controllerRef = useRef<AbortController | undefined>(undefined);
  const incoming = useMemo(
    () =>
      createIncomingActivityRefresh((signal) =>
        refreshConfiguredIncomingErc20Activity(database, { signal }),
      ),
    [database],
  );
  const refreshIncoming = incoming.refresh;
  const refreshGeneration = useRef(0);
  const focusedRef = useRef(false);
  const [incomingRefreshing, setIncomingRefreshing] = useState(false);
  const [checkedUncertain, setCheckedUncertain] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [recovery, setRecovery] = useState<RecoveryState | undefined>();
  const [notice, setNotice] = useState<
    { readonly message: string; readonly tone: "error" | "notice" } | undefined
  >();
  const [archivedOperationIds, setArchivedOperationIds] = useState<
    ReadonlySet<string>
  >(() => new Set());

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      controllerRef.current?.abort();
      controllerRef.current = undefined;
      incoming.cancel();
    };
  }, [incoming]);

  const loadArchives = useCallback(async () => {
    try {
      const archived = await listArchivedActivityOperationIds(database);
      if (mountedRef.current) setArchivedOperationIds(archived);
    } catch {
      if (mountedRef.current) {
        setNotice({
          message: "Local Activity visibility could not be read.",
          tone: "error",
        });
      }
    }
  }, [database]);

  useEffect(() => {
    const task = setTimeout(() => void loadArchives(), 0);
    return () => clearTimeout(task);
  }, [loadArchives]);

  const refreshActivity = useCallback(
    async (resetUncertain: boolean) => {
      const generation = ++refreshGeneration.current;
      if (resetUncertain) setCheckedUncertain(new Set());
      setIncomingRefreshing(true);
      try {
        if (!(await refreshIncoming())) return;
        if (
          generation !== refreshGeneration.current ||
          !focusedRef.current ||
          !mountedRef.current
        )
          return;
        await Promise.all([refreshTimeline(), loadArchives()]);
      } finally {
        if (generation === refreshGeneration.current && mountedRef.current) {
          setIncomingRefreshing(false);
        }
      }
    },
    [loadArchives, refreshIncoming, refreshTimeline],
  );

  useFocusEffect(
    useCallback(() => {
      focusedRef.current = true;
      void refreshActivity(false);
      return () => {
        focusedRef.current = false;
        refreshGeneration.current += 1;
        if (mountedRef.current) setIncomingRefreshing(false);
        incoming.cancel();
      };
    }, [incoming, refreshActivity]),
  );

  const refresh = useCallback(() => refreshActivity(true), [refreshActivity]);

  const archive = useCallback(
    (entry: ActivityTimelineEntry) => {
      archiveAction.run(async () => {
        try {
          const changed = await archiveActivityOperation(database, {
            operationId: entry.operationId,
            expectedUpdatedAt: entry.updatedAt,
            archivedAtMs: Date.now(),
          });
          if (!mountedRef.current) return;
          if (!changed) {
            setNotice({
              message:
                "That Activity record changed before it could be archived.",
              tone: "error",
            });
            return;
          }
          await loadArchives();
          setNotice({ message: "Archived on this device.", tone: "notice" });
        } catch {
          if (mountedRef.current) {
            setNotice({
              message: "That Activity record could not be archived.",
              tone: "error",
            });
          }
        }
      });
    },
    [archiveAction, database, loadArchives],
  );

  const restore = useCallback(
    (operationId: string) => {
      archiveAction.run(async () => {
        try {
          await restoreArchivedActivityOperation(database, operationId);
          if (!mountedRef.current) return;
          await loadArchives();
          setNotice({ message: "Restored to Activity.", tone: "notice" });
        } catch {
          if (mountedRef.current) {
            setNotice({
              message: "That Activity record could not be restored.",
              tone: "error",
            });
          }
        }
      });
    },
    [archiveAction, database, loadArchives],
  );

  const clear = useCallback(
    (entries: readonly ActivityTimelineEntry[]) => {
      const clearable = entries.filter(canClearActivityEntry);
      if (clearable.length === 0) return;
      const candidates = clearable.filter(
        (entry) =>
          entry.kind !== "walletconnect-request" &&
          entry.kind !== "incoming-erc20",
      );
      clearAction.run(() =>
        Alert.alert(
          "Clear completed Activity?",
          "This permanently removes completed local Activity and saved recent recipients. Pending submissions and Earn workflow records stay available.",
          [
            { text: "Cancel", style: "cancel", onPress: clearAction.release },
            {
              text: "Clear history",
              style: "destructive",
              onPress: () => {
                clearAction.release();
                void (async () => {
                  try {
                    const result = await clearCompletedActivityHistory(
                      database,
                      candidates.map((entry) => ({
                        operationId: entry.operationId,
                        expectedUpdatedAt: entry.updatedAt,
                      })),
                    );
                    if (!mountedRef.current) return;
                    await Promise.all([refreshTimeline(), loadArchives()]);
                    setNotice({
                      message:
                        candidates.length === 0
                          ? "Cleared local Activity records from this device."
                          : result.skipped === 0
                            ? `Cleared ${result.cleared} local Activity ${result.cleared === 1 ? "record" : "records"}.`
                            : `Cleared ${result.cleared}; kept ${result.skipped} protected or changed ${result.skipped === 1 ? "record" : "records"}.`,
                      tone: "notice",
                    });
                  } catch {
                    if (mountedRef.current) {
                      setNotice({
                        message:
                          "Completed Activity could not be cleared. Nothing was changed.",
                        tone: "error",
                      });
                    }
                  }
                })();
              },
            },
          ],
          { onDismiss: clearAction.release },
        ),
      );
    },
    [clearAction, database, loadArchives, refreshTimeline],
  );

  const runRecovery = useCallback(
    async (action: RecoveryAction, operationId: string) => {
      if (controllerRef.current) return;
      const controller = new AbortController();
      controllerRef.current = controller;
      setRecovery({ action, operationId });
      setNotice(undefined);
      try {
        const options = { signal: controller.signal };
        const result =
          action === "submit"
            ? await submitProductionSignedTransaction(
                database,
                operationId,
                options,
              )
            : action === "check"
              ? await reconcileProductionUncertainTransaction(
                  database,
                  operationId,
                  options,
                )
              : await retryProductionUncertainTransaction(
                  database,
                  operationId,
                  options,
                );
        if (controller.signal.aborted || !mountedRef.current) return;

        if (result.outcome === "submitted") {
          setCheckedUncertain((current) =>
            updateCheckedUncertain(current, operationId, "submitted"),
          );
          setNotice({
            message:
              action === "check"
                ? "The exact transaction hash was found on the network."
                : "The saved transaction was submitted. Check Activity for network status.",
            tone: "notice",
          });
        } else if (action === "check") {
          setCheckedUncertain((current) =>
            updateCheckedUncertain(current, operationId, "no-evidence"),
          );
          setNotice({
            message:
              "No exact-hash network evidence was found. You can retry the identical signed bytes.",
            tone: "notice",
          });
        } else {
          setCheckedUncertain((current) =>
            updateCheckedUncertain(current, operationId, "failed"),
          );
          setNotice({
            message:
              "The submission result is uncertain. Check status before retrying.",
            tone: "error",
          });
        }
        await refreshTimeline();
      } catch {
        if (!controller.signal.aborted && mountedRef.current) {
          setCheckedUncertain((current) =>
            updateCheckedUncertain(current, operationId, "failed"),
          );
          setNotice({
            message:
              action === "check"
                ? "Could not check transaction status. Nothing was resent."
                : "Could not complete the submission. Check status before trying again.",
            tone: "error",
          });
          await refreshTimeline();
        }
      } finally {
        if (controllerRef.current === controller) {
          controllerRef.current = undefined;
          if (mountedRef.current) setRecovery(undefined);
        }
      }
    },
    [database, refreshTimeline],
  );

  const confirmRetry = useCallback(
    (operationId: string) => {
      if (
        !canOfferIdenticalByteRetry(
          checkedUncertain,
          operationId,
          controllerRef.current !== undefined,
        )
      ) {
        return;
      }
      retryAlert.run(() =>
        Alert.alert(
          "Retry identical signed transaction?",
          "Wren will resend the exact signed bytes recorded for this transaction. It will not sign again.",
          [
            { onPress: retryAlert.release, text: "Cancel", style: "cancel" },
            {
              text: "Retry identical bytes",
              style: "destructive",
              onPress: () => {
                retryAlert.release();
                if (
                  canStartIdenticalByteRetry(
                    checkedUncertain,
                    operationId,
                    controllerRef.current !== undefined,
                    true,
                  )
                ) {
                  void runRecovery("retry", operationId);
                }
              },
            },
          ],
          { onDismiss: retryAlert.release },
        ),
      );
    },
    [checkedUncertain, retryAlert, runRecovery],
  );

  return (
    <ActivityScreen
      checkedUncertain={checkedUncertain}
      archivedOperationIds={archivedOperationIds}
      onArchive={archive}
      onCheckStatus={(operationId) => void runRecovery("check", operationId)}
      onClear={clear}
      onOpen={(operationId) =>
        void navigateOnce({
          pathname: "/activity/[operationId]",
          params: { operationId },
        })
      }
      onRefresh={() => void refresh()}
      onRetryIdenticalBytes={confirmRetry}
      onRestore={restore}
      onSubmitSigned={(operationId) => void runRecovery("submit", operationId)}
      {...(notice ? { notice } : {})}
      {...(recovery ? { recovery } : {})}
      refreshing={timeline.refreshing || incomingRefreshing}
      snapshot={timeline}
      valuesHidden={privacy.accountValuesHidden}
    />
  );
}
