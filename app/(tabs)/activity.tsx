import { useSQLiteContext } from "expo-sqlite";
import { useCallback, useEffect, useRef, useState } from "react";
import { Alert } from "react-native";

import { useActivityTimeline } from "../../src/application/useActivityTimeline";
import {
  canOfferIdenticalByteRetry,
  canStartIdenticalByteRetry,
  updateCheckedUncertain,
} from "../../src/application/activityRecoveryPolicy";
import { ActivityScreen } from "../../src/components/activity/ActivityScreen";
import { useSingleAction } from "../../src/components/useSingleAction";
import { useSingleNavigation } from "../../src/components/useSingleNavigation";
import {
  reconcileProductionUncertainTransaction,
  retryProductionUncertainTransaction,
  submitProductionSignedTransaction,
} from "../../src/application/transactionExecutionRuntime.native";

type RecoveryAction = "check" | "retry" | "submit";

type RecoveryState = Readonly<{
  action: RecoveryAction;
  operationId: string;
}>;

export default function ActivityRoute() {
  const database = useSQLiteContext();
  const navigateOnce = useSingleNavigation();
  const retryAlert = useSingleAction();
  const timeline = useActivityTimeline(database);
  const refreshTimeline = timeline.refresh;
  const mountedRef = useRef(true);
  const controllerRef = useRef<AbortController | undefined>(undefined);
  const [checkedUncertain, setCheckedUncertain] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [recovery, setRecovery] = useState<RecoveryState | undefined>();
  const [notice, setNotice] = useState<
    { readonly message: string; readonly tone: "error" | "notice" } | undefined
  >();

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      controllerRef.current?.abort();
      controllerRef.current = undefined;
    };
  }, []);

  const refresh = useCallback(async () => {
    setCheckedUncertain(new Set());
    await refreshTimeline();
  }, [refreshTimeline]);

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
      onCheckStatus={(operationId) => void runRecovery("check", operationId)}
      onOpen={(operationId) =>
        void navigateOnce({
          pathname: "/activity/[operationId]",
          params: { operationId },
        })
      }
      onRefresh={() => void refresh()}
      onRetryIdenticalBytes={confirmRetry}
      onSubmitSigned={(operationId) => void runRecovery("submit", operationId)}
      {...(notice ? { notice } : {})}
      {...(recovery ? { recovery } : {})}
      refreshing={timeline.refreshing}
      snapshot={timeline}
    />
  );
}
