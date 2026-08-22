import { useFocusEffect } from "expo-router";
import { useSQLiteContext } from "expo-sqlite";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState } from "react-native";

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
import { WrenNotice } from "../../src/components/WrenNotice";
import { WrenReviewOverlay } from "../../src/components/WrenReviewOverlay";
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
  const archiveAction = useSingleAction();
  const clearAction = useSingleAction();
  const timeline = useActivityTimeline(database);
  const privacy = useBalancePrivacyPresentation(
    database,
    NO_BALANCE_PRIVACY_SCOPES,
  );
  const refreshTimeline = timeline.refresh;
  const mountedRef = useRef(true);
  const focusedRef = useRef(false);
  const appActiveRef = useRef(AppState.currentState === "active");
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
  const [retryCandidate, setRetryCandidate] = useState<string>();
  const [clearCandidates, setClearCandidates] =
    useState<readonly ActivityTimelineEntry[]>();
  const [clearing, setClearing] = useState(false);
  const retryLauncherRef = useRef<unknown>(null);
  const clearLauncherRef = useRef<unknown>(null);

  const isInteractive = useCallback(
    () => mountedRef.current && focusedRef.current && appActiveRef.current,
    [],
  );

  const invalidateRouteWork = useCallback(() => {
    refreshGeneration.current += 1;
    controllerRef.current?.abort();
    controllerRef.current = undefined;
    incoming.cancel();
    setIncomingRefreshing(false);
    setRecovery(undefined);
    setRetryCandidate(undefined);
    setClearCandidates(undefined);
    setClearing(false);
  }, [incoming]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      refreshGeneration.current += 1;
      controllerRef.current?.abort();
      incoming.cancel();
    };
  }, [incoming]);

  const loadArchives = useCallback(async () => {
    if (!isInteractive()) return;
    try {
      const archived = await listArchivedActivityOperationIds(database);
      if (isInteractive()) setArchivedOperationIds(archived);
    } catch {
      if (isInteractive()) {
        setNotice({
          message: "Local Activity visibility could not be read.",
          tone: "error",
        });
      }
    }
  }, [database, isInteractive]);

  const refreshActivity = useCallback(
    async (resetUncertain: boolean) => {
      if (!isInteractive()) return;
      const generation = ++refreshGeneration.current;
      if (resetUncertain) setCheckedUncertain(new Set());
      setIncomingRefreshing(true);
      try {
        if (!(await refreshIncoming())) return;
        if (generation !== refreshGeneration.current || !isInteractive())
          return;
        await Promise.all([refreshTimeline(), loadArchives()]);
      } finally {
        if (generation === refreshGeneration.current && isInteractive()) {
          setIncomingRefreshing(false);
        }
      }
    },
    [isInteractive, loadArchives, refreshIncoming, refreshTimeline],
  );

  useFocusEffect(
    useCallback(() => {
      focusedRef.current = true;
      void refreshActivity(false);
      return () => {
        focusedRef.current = false;
        invalidateRouteWork();
      };
    }, [invalidateRouteWork, refreshActivity]),
  );

  useEffect(() => {
    const reconcileAppState = (nextState: string) => {
      appActiveRef.current = nextState === "active";
      if (nextState !== "active") {
        invalidateRouteWork();
        return;
      }
      if (focusedRef.current && mountedRef.current) {
        void refreshActivity(false);
      }
    };
    const subscription = AppState.addEventListener("change", reconcileAppState);
    appActiveRef.current = AppState.currentState === "active";
    if (!appActiveRef.current) invalidateRouteWork();
    return () => subscription.remove();
  }, [invalidateRouteWork, refreshActivity]);

  const refresh = useCallback(() => refreshActivity(true), [refreshActivity]);

  const archive = useCallback(
    (entry: ActivityTimelineEntry) => {
      if (!isInteractive()) return;
      archiveAction.run(async () => {
        if (!isInteractive()) return;
        try {
          const changed = await archiveActivityOperation(database, {
            operationId: entry.operationId,
            expectedUpdatedAt: entry.updatedAt,
            archivedAtMs: Date.now(),
          });
          if (!isInteractive()) return;
          if (!changed) {
            setNotice({
              message:
                "That Activity record changed before it could be archived.",
              tone: "error",
            });
            return;
          }
          await loadArchives();
          if (!isInteractive()) return;
          setNotice({ message: "Archived on this device.", tone: "notice" });
        } catch {
          if (isInteractive()) {
            setNotice({
              message: "That Activity record could not be archived.",
              tone: "error",
            });
          }
        }
      });
    },
    [archiveAction, database, isInteractive, loadArchives],
  );

  const restore = useCallback(
    (operationId: string) => {
      if (!isInteractive()) return;
      archiveAction.run(async () => {
        if (!isInteractive()) return;
        try {
          await restoreArchivedActivityOperation(database, operationId);
          if (!isInteractive()) return;
          await loadArchives();
          if (!isInteractive()) return;
          setNotice({ message: "Restored to Activity.", tone: "notice" });
        } catch {
          if (isInteractive()) {
            setNotice({
              message: "That Activity record could not be restored.",
              tone: "error",
            });
          }
        }
      });
    },
    [archiveAction, database, isInteractive, loadArchives],
  );

  const clear = useCallback(
    (entries: readonly ActivityTimelineEntry[], launcher: unknown) => {
      if (!isInteractive()) return;
      const clearable = entries.filter(canClearActivityEntry);
      if (clearable.length === 0) return;
      clearLauncherRef.current = launcher;
      setClearCandidates(clearable);
    },
    [isInteractive],
  );

  const confirmClear = useCallback(() => {
    if (!clearCandidates || clearing || !isInteractive()) return;
    const candidates = clearCandidates;
    clearAction.run(async () => {
      if (!isInteractive()) return;
      setClearing(true);
      try {
        const result = await clearCompletedActivityHistory(
          database,
          candidates
            .filter(
              (entry) =>
                entry.kind !== "walletconnect-request" &&
                entry.kind !== "incoming-erc20",
            )
            .map((entry) => ({
              operationId: entry.operationId,
              expectedUpdatedAt: entry.updatedAt,
            })),
        );
        if (!isInteractive()) return;
        await Promise.all([refreshTimeline(), loadArchives()]);
        if (!isInteractive()) return;
        setClearCandidates(undefined);
        setNotice({
          message:
            result.skipped === 0
              ? `Cleared ${result.cleared} eligible recent or settled supplemental local Activity ${result.cleared === 1 ? "record" : "records"}. Older transaction records not shown remain.`
              : `Cleared ${result.cleared} eligible recent or settled supplemental local Activity ${result.cleared === 1 ? "record" : "records"}; kept ${result.skipped} protected or changed ${result.skipped === 1 ? "record" : "records"}. Older transaction records not shown remain.`,
          tone: "notice",
        });
      } catch {
        if (isInteractive()) {
          setNotice({
            message:
              "Completed Activity could not be cleared. Nothing was changed.",
            tone: "error",
          });
        }
      } finally {
        if (isInteractive()) setClearing(false);
      }
    });
  }, [
    clearAction,
    clearCandidates,
    clearing,
    database,
    isInteractive,
    loadArchives,
    refreshTimeline,
  ]);

  const runRecovery = useCallback(
    async (action: RecoveryAction, operationId: string) => {
      if (!isInteractive() || controllerRef.current) return;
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
        if (controller.signal.aborted || !isInteractive()) return;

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
        if (!controller.signal.aborted && isInteractive()) {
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
          if (isInteractive()) setRecovery(undefined);
        }
      }
    },
    [database, isInteractive, refreshTimeline],
  );

  const confirmRetry = useCallback(
    (operationId: string, launcher: unknown) => {
      if (!isInteractive()) return;
      if (
        !canOfferIdenticalByteRetry(
          checkedUncertain,
          operationId,
          controllerRef.current !== undefined,
        )
      ) {
        return;
      }
      retryLauncherRef.current = launcher;
      setRetryCandidate(operationId);
    },
    [checkedUncertain, isInteractive],
  );

  const confirmRetryIdenticalBytes = useCallback(() => {
    if (!retryCandidate || !isInteractive()) return;
    const operationId = retryCandidate;
    if (
      !canStartIdenticalByteRetry(
        checkedUncertain,
        operationId,
        controllerRef.current !== undefined,
        true,
      )
    ) {
      setRetryCandidate(undefined);
      return;
    }
    setRetryCandidate(undefined);
    void runRecovery("retry", operationId);
  }, [checkedUncertain, isInteractive, retryCandidate, runRecovery]);

  return (
    <>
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
        onSubmitSigned={(operationId) =>
          void runRecovery("submit", operationId)
        }
        {...(notice ? { notice } : {})}
        {...(recovery ? { recovery } : {})}
        refreshing={timeline.refreshing || incomingRefreshing}
        snapshot={timeline}
        valuesHidden={privacy.accountValuesHidden}
      />
      <WrenReviewOverlay
        confirmLabel="Retry identical bytes"
        consequence="Wren will resend the exact signed bytes already stored for this transaction. It will not sign again. The network may still have accepted the first submission."
        kind="destructive"
        onCancel={() => setRetryCandidate(undefined)}
        onConfirm={confirmRetryIdenticalBytes}
        restoreFocusRef={retryLauncherRef}
        title="Retry identical signed transaction?"
        visible={retryCandidate !== undefined}
      >
        <WrenNotice
          message="Only retry after the exact transaction hash was checked and no network evidence was found."
          title="Duplicate submission risk"
          tone="warning"
        />
      </WrenReviewOverlay>
      <WrenReviewOverlay
        confirmLabel="Clear local records"
        consequence="This permanently removes eligible completed transaction records from Wren's recent Activity list, every settled WalletConnect request and confirmed incoming token-transfer presentation record stored on this device, and saved recent recipients. Older transaction records not shown stay on this device. It does not remove on-chain history."
        kind="destructive"
        onCancel={() => setClearCandidates(undefined)}
        onConfirm={confirmClear}
        pending={clearing}
        pendingLabel="Clearing local history…"
        restoreFocusRef={clearLauncherRef}
        title="Clear eligible recent records?"
        visible={clearCandidates !== undefined}
      >
        <WrenNotice
          message="Pending submissions, Earn workflows, protected records, and incoming-token discovery cursors stay available."
          title="Protected records stay available"
        />
      </WrenReviewOverlay>
    </>
  );
}
