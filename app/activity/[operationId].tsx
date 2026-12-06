import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import * as Linking from "expo-linking";
import * as Clipboard from "expo-clipboard";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AccessibilityInfo,
  AppState,
  findNodeHandle,
  Text,
} from "react-native";

import { isProtectedNativePresentationActive } from "../../src/adapters/nativeVault/nativePresentation";
import { usePublicDatabase } from "../../src/components/PublicDatabaseProvider";
import { useActivityDetail } from "../../src/application/useActivityDetail";
import { walletConnectSubmissionInProgress } from "../../src/application/walletConnectSubmissionProgress";
import {
  activityCounterpartyContactAction,
  activityExplorerTransactionUrl,
} from "../../src/application/activityDetailConvenience";
import { readAccountRegistryInTransaction } from "../../src/adapters/sqlite/accountRegistry";
import { listContactsInTransaction } from "../../src/adapters/sqlite/contacts";
import {
  reconcileProductionUncertainTransaction,
  retryProductionUncertainTransaction,
  submitProductionSignedTransaction,
} from "../../src/application/transactionExecutionRuntime.native";
import { listCustomErc20Definitions } from "../../src/adapters/sqlite/customErc20Definitions";
import { useEip7702Clearance } from "../../src/application/useEip7702Clearance";
import {
  discardRecoveredTransactionReplacementProduct,
  executeTransactionReplacement,
  readTransactionReplacementProductView,
  reconcileTransactionReplacementProduct,
  retryUncertainTransactionReplacementProduct,
  type TransactionReplacementProductView,
} from "../../src/application/transactionReplacementProductRuntime.native";
import { ActivityDetailScreen } from "../../src/components/activity/ActivityDetailScreen";
import { useBalancePrivacyPresentation } from "../../src/components/assets/useBalancePrivacyPresentation";
import { useSingleAction } from "../../src/components/useSingleAction";
import { useSingleNavigation } from "../../src/components/useSingleNavigation";
import { useCopyFeedback } from "../../src/components/useCopyFeedback";
import { WrenReviewOverlay } from "../../src/components/WrenReviewOverlay";
import type { Account } from "../../src/domain/account";
import type { Contact } from "../../src/domain/contact";

type CopyLabel = "From" | "To" | "Transaction hash";
const OPERATION_ID = /^txop:[0-9a-f]{32}$/;
const NO_BALANCE_PRIVACY_SCOPES = Object.freeze([]);

export default function ActivityDetailRoute() {
  const database = usePublicDatabase();
  const router = useRouter();
  const copyAction = useSingleAction();
  const externalAction = useSingleAction();
  const navigateOnce = useSingleNavigation();
  const params = useLocalSearchParams<{ operationId?: string | string[] }>();
  const titleRef = useRef<Text>(null);
  const retryLauncherRef = useRef<unknown>(null);
  const focused = useRef(false);
  const appActive = useRef(AppState.currentState === "active");
  const recoveryController = useRef<AbortController | undefined>(undefined);
  const replacementController = useRef<AbortController | undefined>(undefined);
  const replacementSubmitting = useRef(false);
  const replacementGeneration = useRef(0);
  const counterpartyDirectoryGeneration = useRef(0);
  const copyGeneration = useRef(0);
  const [copyFeedback, showCopyFeedback, clearCopied] =
    useCopyFeedback<CopyLabel>();
  const [copyFailure, setCopyFailure] = useState<string>();
  const [actionFailure, setActionFailure] = useState<string>();
  const [counterpartyDirectory, setCounterpartyDirectory] = useState<
    | Readonly<{
        accounts: readonly Account[];
        contacts: readonly Contact[];
      }>
    | undefined
  >();
  const [recoveryAction, setRecoveryAction] = useState<
    "check" | "retry" | "submit"
  >();
  const [recoveryNotice, setRecoveryNotice] = useState<
    | Readonly<{ message: string; tone: "danger" | "success" | "warning" }>
    | undefined
  >();
  const [retryReady, setRetryReady] = useState(false);
  const [retryReviewVisible, setRetryReviewVisible] = useState(false);
  const [replacementView, setReplacementView] =
    useState<TransactionReplacementProductView>();
  const [replacementAction, setReplacementAction] = useState<
    "speed-up" | "cancel" | "check" | "retry" | "discard"
  >();
  const [replacementPhase, setReplacementPhase] = useState<
    "preparing" | "submitting"
  >();
  const [replacementNotice, setReplacementNotice] = useState<
    | Readonly<{
        message: string;
        tone: "danger" | "info" | "success" | "warning";
      }>
    | undefined
  >();
  const [replacementRetryReady, setReplacementRetryReady] = useState(false);
  const [replacementRetryReviewVisible, setReplacementRetryReviewVisible] =
    useState(false);
  const [loadedTokenPresentation, setLoadedTokenPresentation] = useState<
    | Readonly<{
        identity: string;
        value: Readonly<{
          decimals: number;
          symbol: string;
          unverified: true;
        }>;
      }>
    | undefined
  >();
  const tokenPresentationGeneration = useRef(0);
  const operationId = useMemo(() => {
    const candidate = params.operationId;
    return typeof candidate === "string" && OPERATION_ID.test(candidate)
      ? candidate
      : undefined;
  }, [params.operationId]);
  const detail = useActivityDetail(database, operationId ?? "");
  const privacy = useBalancePrivacyPresentation(
    database,
    NO_BALANCE_PRIVACY_SCOPES,
  );
  const clearance = useEip7702Clearance(
    database,
    detail.detail?.local.kind === "eip7702-revocation"
      ? operationId
      : undefined,
  );
  const tokenChainId = detail.detail?.local.chainId;
  const tokenContract = detail.detail?.local.erc20?.tokenContract;
  const tokenIdentity =
    tokenChainId && tokenContract
      ? `${tokenChainId}/${tokenContract.toLowerCase()}`
      : undefined;
  const tokenPresentation =
    loadedTokenPresentation &&
    loadedTokenPresentation.identity === tokenIdentity
      ? loadedTokenPresentation.value
      : undefined;
  const counterpartyContactAction =
    detail.detail && counterpartyDirectory
      ? activityCounterpartyContactAction(
          detail.detail.local,
          counterpartyDirectory.accounts,
          counterpartyDirectory.contacts,
        )
      : undefined;
  const explorerUrl = detail.detail
    ? activityExplorerTransactionUrl(
        detail.detail.chain.explorer,
        detail.detail.local.transactionHash,
      )
    : undefined;

  const refreshReplacement = useCallback(async () => {
    if (!operationId || !focused.current || !appActive.current) return;
    const generation = ++replacementGeneration.current;
    try {
      const next = await readTransactionReplacementProductView(
        database,
        operationId,
      );
      if (
        generation === replacementGeneration.current &&
        focused.current &&
        appActive.current
      ) {
        setReplacementView(next);
      }
    } catch {
      if (
        generation === replacementGeneration.current &&
        focused.current &&
        appActive.current
      ) {
        setReplacementView(undefined);
      }
    }
  }, [database, operationId]);

  useEffect(() => {
    if (detail.phase !== "ready" && detail.phase !== "stale") return;
    const task = setTimeout(() => void refreshReplacement(), 0);
    return () => clearTimeout(task);
  }, [detail.phase, detail.refreshedAtMs, refreshReplacement]);

  useEffect(() => {
    const generation = ++tokenPresentationGeneration.current;
    if (!tokenChainId || !tokenContract || !tokenIdentity) return;
    void listCustomErc20Definitions(database)
      .then((records) => {
        if (
          generation !== tokenPresentationGeneration.current ||
          !focused.current ||
          !appActive.current
        ) {
          return;
        }
        const record = records.find(
          ({ observation }) =>
            observation.definition.chainId === tokenChainId &&
            observation.definition.contractAddress.toLowerCase() ===
              tokenContract.toLowerCase(),
        );
        if (!record) return;
        setLoadedTokenPresentation({
          identity: tokenIdentity,
          value: {
            decimals: record.observation.definition.decimals,
            symbol: record.observation.definition.symbol,
            unverified: true,
          },
        });
      })
      .catch(() => undefined);
    return () => {
      tokenPresentationGeneration.current += 1;
    };
  }, [database, tokenChainId, tokenContract, tokenIdentity]);

  const clearCopyFeedback = useCallback(() => {
    copyGeneration.current += 1;
    clearCopied();
    setCopyFailure(undefined);
  }, [clearCopied]);

  const loadCounterpartyDirectory = useCallback(async () => {
    const directoryGeneration = ++counterpartyDirectoryGeneration.current;
    if (!focused.current || !appActive.current) return;
    try {
      let captured:
        | Readonly<{
            accounts: readonly Account[];
            contacts: readonly Contact[];
          }>
        | undefined;
      await database.withExclusiveTransactionAsync(async (transaction) => {
        const registry = await readAccountRegistryInTransaction(transaction);
        const contacts = await listContactsInTransaction(transaction);
        captured = Object.freeze({
          accounts: registry.accounts,
          contacts,
        });
      });
      if (
        captured &&
        focused.current &&
        appActive.current &&
        directoryGeneration === counterpartyDirectoryGeneration.current
      ) {
        setCounterpartyDirectory(captured);
      }
    } catch {
      // Contact shortcuts are optional; exact transaction detail remains usable.
    }
  }, [database]);

  useFocusEffect(
    useCallback(() => {
      focused.current = true;
      setActionFailure(undefined);
      setCounterpartyDirectory(undefined);
      void loadCounterpartyDirectory();
      const frame = requestAnimationFrame(() => {
        const handle = findNodeHandle(titleRef.current);
        if (handle !== null) AccessibilityInfo.setAccessibilityFocus(handle);
      });
      return () => {
        focused.current = false;
        counterpartyDirectoryGeneration.current += 1;
        recoveryController.current?.abort();
        recoveryController.current = undefined;
        replacementController.current?.abort();
        replacementController.current = undefined;
        replacementSubmitting.current = false;
        replacementGeneration.current += 1;
        cancelAnimationFrame(frame);
        clearCopyFeedback();
        setActionFailure(undefined);
        setRecoveryAction(undefined);
        setRetryReviewVisible(false);
        setReplacementView(undefined);
        setReplacementAction(undefined);
        setReplacementPhase(undefined);
        setReplacementNotice(undefined);
        setReplacementRetryReady(false);
        setReplacementRetryReviewVisible(false);
      };
    }, [clearCopyFeedback, loadCounterpartyDirectory]),
  );

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (nextState) => {
      appActive.current = nextState === "active";
      if (appActive.current && focused.current) {
        void loadCounterpartyDirectory();
      } else if (!appActive.current) {
        counterpartyDirectoryGeneration.current += 1;
      }
      if (!appActive.current) clearCopyFeedback();
      if (!appActive.current) setActionFailure(undefined);
      if (!appActive.current) {
        recoveryController.current?.abort();
        recoveryController.current = undefined;
        if (
          !isProtectedNativePresentationActive() &&
          !replacementSubmitting.current
        ) {
          replacementController.current?.abort();
          replacementController.current = undefined;
          replacementGeneration.current += 1;
          setReplacementView(undefined);
          setReplacementAction(undefined);
          setReplacementPhase(undefined);
          setReplacementNotice(undefined);
          setReplacementRetryReady(false);
          setReplacementRetryReviewVisible(false);
        }
        setRecoveryAction(undefined);
        setRetryReviewVisible(false);
        tokenPresentationGeneration.current += 1;
        setLoadedTokenPresentation(undefined);
      }
    });
    return () => subscription.remove();
  }, [clearCopyFeedback, loadCounterpartyDirectory]);

  const copy = useCallback(
    async (value: string, label: CopyLabel) => {
      if (!focused.current || !appActive.current) return;
      const current = ++copyGeneration.current;
      try {
        if (!(await Clipboard.setStringAsync(value)))
          throw new Error("clipboard-write-failed");
        if (current !== copyGeneration.current) return;
        setCopyFailure(undefined);
        showCopyFeedback(label);
        AccessibilityInfo.announceForAccessibility(copyFeedbackMessage(label));
      } catch {
        if (current !== copyGeneration.current) return;
        const message = copyFailureMessage(label);
        clearCopied();
        setCopyFailure(message);
        AccessibilityInfo.announceForAccessibility(message);
      }
    },
    [clearCopied, showCopyFeedback],
  );

  const onCopy = useCallback(
    (value: string, label: CopyLabel) => {
      copyAction.run(() => copy(value, label));
    },
    [copy, copyAction],
  );
  const openExplorer = useCallback(() => {
    if (!explorerUrl || !focused.current || !appActive.current) return;
    externalAction.run(async () => {
      setActionFailure(undefined);
      try {
        await Linking.openURL(explorerUrl);
      } catch {
        if (focused.current && appActive.current) {
          setActionFailure("The transaction explorer could not be opened.");
        }
      }
    });
  }, [explorerUrl, externalAction]);
  const saveCounterparty = useCallback(() => {
    if (
      counterpartyContactAction?.kind !== "save" ||
      !focused.current ||
      !appActive.current
    )
      return;
    setActionFailure(undefined);
    navigateOnce({
      pathname: "/contacts/add",
      params: { address: counterpartyContactAction.address },
    });
  }, [counterpartyContactAction, navigateOnce]);
  const openCounterpartyContact = useCallback(() => {
    if (
      counterpartyContactAction?.kind !== "open" ||
      !focused.current ||
      !appActive.current
    )
      return;
    setActionFailure(undefined);
    navigateOnce({
      pathname: "/contacts/[id]",
      params: { id: counterpartyContactAction.contactId },
    });
  }, [counterpartyContactAction, navigateOnce]);
  const onBack = useCallback(() => {
    clearCopyFeedback();
    if (router.canGoBack()) router.back();
    else router.replace("/activity");
  }, [clearCopyFeedback, router]);

  const runRecovery = useCallback(
    async (action: "check" | "retry" | "submit") => {
      if (
        !operationId ||
        walletConnectSubmissionInProgress(operationId) ||
        detail.detail?.status === "submitting" ||
        recoveryController.current ||
        !focused.current ||
        !appActive.current
      ) {
        return;
      }
      const controller = new AbortController();
      recoveryController.current = controller;
      setRecoveryAction(action);
      setRecoveryNotice(undefined);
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
        if (
          controller.signal.aborted ||
          !focused.current ||
          !appActive.current
        ) {
          return;
        }
        if (result.outcome === "submitted") {
          setRetryReady(false);
          setRecoveryNotice({
            message:
              action === "check"
                ? "The exact transaction was found on the network."
                : "The transaction was submitted.",
            tone: "success",
          });
        } else {
          setRetryReady(action === "check");
          setRecoveryNotice({
            message:
              action === "check"
                ? "This transaction wasn’t found on the network yet."
                : "Submission is still uncertain. Check again before retrying.",
            tone: "warning",
          });
        }
        await detail.refresh();
      } catch {
        if (
          !controller.signal.aborted &&
          focused.current &&
          appActive.current
        ) {
          setRecoveryNotice({
            message:
              action === "check"
                ? "Status could not be checked. Nothing was resent."
                : "The transaction could not be submitted. Check its status before trying again.",
            tone: "danger",
          });
          await detail.refresh();
        }
      } finally {
        if (recoveryController.current === controller) {
          recoveryController.current = undefined;
          if (focused.current && appActive.current) {
            setRecoveryAction(undefined);
          }
        }
      }
    },
    [database, detail, operationId],
  );

  const requestRetry = useCallback(
    (launcher: unknown) => {
      if (!retryReady || recoveryAction !== undefined) return;
      retryLauncherRef.current = launcher;
      setRetryReviewVisible(true);
    },
    [recoveryAction, retryReady],
  );

  const confirmRetry = useCallback(() => {
    if (!retryReady || recoveryAction !== undefined) return;
    setRetryReviewVisible(false);
    void runRecovery("retry");
  }, [recoveryAction, retryReady, runRecovery]);

  const runReplacement = useCallback(
    async (kind: "speed-up" | "cancel") => {
      if (
        !operationId ||
        replacementController.current ||
        !focused.current ||
        !appActive.current
      ) {
        return;
      }
      const controller = new AbortController();
      replacementController.current = controller;
      replacementSubmitting.current = false;
      setReplacementAction(kind);
      setReplacementPhase("preparing");
      setReplacementNotice(undefined);
      setReplacementRetryReady(false);
      try {
        const result = await executeTransactionReplacement(database, {
          originalOperationId: operationId,
          replacementKind: kind,
          signal: controller.signal,
          onSubmitting: () => {
            replacementSubmitting.current = true;
            if (focused.current) setReplacementPhase("submitting");
          },
        });
        if (controller.signal.aborted || !focused.current) return;
        setReplacementNotice(replacementOutcomeCopy(result.outcome, kind));
        await Promise.all([detail.refresh(), refreshReplacement()]);
      } catch {
        if (!controller.signal.aborted && focused.current) {
          setReplacementNotice(
            replacementSubmitting.current
              ? {
                  message:
                    "Replacement was signed, but submission could not be confirmed. Check replacement status before retrying.",
                  tone: "warning",
                }
              : {
                  message:
                    "Replacement could not be prepared. Nothing new was sent.",
                  tone: "warning",
                },
          );
          await refreshReplacement();
        }
      } finally {
        if (replacementController.current === controller) {
          replacementController.current = undefined;
          replacementSubmitting.current = false;
          if (focused.current) {
            setReplacementAction(undefined);
            setReplacementPhase(undefined);
          }
        }
      }
    },
    [database, detail, operationId, refreshReplacement],
  );

  const runReplacementRecovery = useCallback(
    async (action: "check" | "retry" | "discard") => {
      const attempt = replacementView?.activeAttempt;
      if (
        !attempt ||
        replacementController.current ||
        !focused.current ||
        !appActive.current
      ) {
        return;
      }
      const controller = new AbortController();
      replacementController.current = controller;
      setReplacementAction(action);
      setReplacementNotice(undefined);
      try {
        let notice: Readonly<{
          message: string;
          tone: "danger" | "info" | "success" | "warning";
        }>;
        let mayRetry = false;
        if (action === "discard") {
          await discardRecoveredTransactionReplacementProduct(
            database,
            attempt.attemptId,
          );
          notice = {
            message: "The unsubmitted replacement was discarded.",
            tone: "info",
          };
        } else if (action === "retry") {
          const result = await retryUncertainTransactionReplacementProduct(
            database,
            attempt.attemptId,
            controller.signal,
          );
          notice =
            result.outcome === "submitted"
              ? {
                  message: "The exact replacement was submitted.",
                  tone: "info",
                }
              : {
                  message:
                    "Submission is still uncertain. Check again before another action.",
                  tone: "warning",
                };
        } else {
          const result = await reconcileTransactionReplacementProduct(
            database,
            attempt.attemptId,
            controller.signal,
          );
          mayRetry =
            attempt.state === "submission-uncertain" &&
            result.outcome === "pending";
          notice = replacementRecoveryCopy(result.outcome);
        }
        if (controller.signal.aborted || !focused.current || !appActive.current)
          return;
        setReplacementRetryReady(mayRetry);
        setReplacementNotice(notice);
        await Promise.all([detail.refresh(), refreshReplacement()]);
      } catch {
        if (
          !controller.signal.aborted &&
          focused.current &&
          appActive.current
        ) {
          setReplacementNotice({
            message:
              "Replacement status could not be updated. Nothing was resent.",
            tone: "warning",
          });
          await refreshReplacement();
        }
      } finally {
        if (replacementController.current === controller) {
          replacementController.current = undefined;
          if (focused.current && appActive.current)
            setReplacementAction(undefined);
        }
      }
    },
    [database, detail, refreshReplacement, replacementView?.activeAttempt],
  );

  return (
    <>
      <ActivityDetailScreen
        {...(actionFailure === undefined ? {} : { actionFailure })}
        eip7702Clearance={clearance}
        {...(copyFeedback === undefined ? {} : { copyFeedback })}
        {...(copyFailure === undefined ? {} : { copyFailure })}
        onBack={onBack}
        onCheckStatus={() => void runRecovery("check")}
        onCopy={onCopy}
        {...(explorerUrl ? { onOpenExplorer: openExplorer } : {})}
        {...(counterpartyContactAction?.kind === "open"
          ? { onOpenCounterpartyContact: openCounterpartyContact }
          : {})}
        onRefresh={detail.refresh}
        onRequestRetry={requestRetry}
        onSubmitSigned={() => void runRecovery("submit")}
        recoveryAction={recoveryAction}
        recoveryNotice={recoveryNotice}
        replacementAction={replacementAction}
        replacementPhase={replacementPhase}
        replacementNotice={replacementNotice}
        replacementRetryReady={replacementRetryReady}
        replacementView={replacementView}
        onCancelReplacement={() => void runReplacement("cancel")}
        onCheckReplacement={() => void runReplacementRecovery("check")}
        onDiscardReplacement={() => void runReplacementRecovery("discard")}
        onRequestReplacementRetry={() => setReplacementRetryReviewVisible(true)}
        onSpeedUp={() => void runReplacement("speed-up")}
        {...(counterpartyContactAction?.kind === "save"
          ? { onSaveCounterparty: saveCounterparty }
          : {})}
        retryReady={retryReady}
        snapshot={detail}
        {...(tokenPresentation === undefined ? {} : { tokenPresentation })}
        titleRef={titleRef}
        valuesHidden={privacy.accountValuesHidden}
      />
      <WrenReviewOverlay
        confirmLabel="Retry same transaction"
        consequence="Resends this already-signed transaction without signing again. Only retry if checking status didn’t find it on the network."
        kind="destructive"
        onCancel={() => setRetryReviewVisible(false)}
        onConfirm={confirmRetry}
        restoreFocusRef={retryLauncherRef}
        title="Retry this transaction?"
        visible={retryReviewVisible}
      />
      <WrenReviewOverlay
        confirmLabel="Retry replacement"
        consequence="Resends the same signed replacement transaction. The original transaction may still confirm first."
        kind="destructive"
        onCancel={() => setReplacementRetryReviewVisible(false)}
        onConfirm={() => {
          setReplacementRetryReviewVisible(false);
          void runReplacementRecovery("retry");
        }}
        title="Retry this replacement?"
        visible={replacementRetryReviewVisible}
      />
    </>
  );
}

function replacementOutcomeCopy(
  outcome:
    | "submitted"
    | "uncertain"
    | "rejected"
    | "expired"
    | "interrupted"
    | "unavailable",
  kind: "speed-up" | "cancel",
): Readonly<{
  message: string;
  tone: "danger" | "info" | "success" | "warning";
}> {
  if (outcome === "submitted") {
    return {
      message:
        kind === "cancel"
          ? "Cancellation attempt submitted. The original may still confirm first."
          : "Speed-up submitted. Either transaction may confirm first.",
      tone: "info",
    };
  }
  if (outcome === "uncertain")
    return {
      message: "Submission is uncertain. Check status before retrying.",
      tone: "warning",
    };
  if (outcome === "rejected" || outcome === "interrupted")
    return {
      message: "Replacement was not signed or sent.",
      tone: "info",
    };
  if (outcome === "expired")
    return {
      message: "Network fees changed. Start again with current fees.",
      tone: "warning",
    };
  return {
    message: "This transaction cannot be replaced right now.",
    tone: "warning",
  };
}

function replacementRecoveryCopy(
  outcome:
    | "confirmed-success"
    | "receipted-reverted"
    | "original-confirmed"
    | "pending"
    | "uncertain",
): Readonly<{
  message: string;
  tone: "danger" | "info" | "success" | "warning";
}> {
  if (outcome === "confirmed-success")
    return { message: "The replacement confirmed.", tone: "success" };
  if (outcome === "receipted-reverted")
    return { message: "The replacement confirmed but failed.", tone: "danger" };
  if (outcome === "original-confirmed")
    return {
      message: "The original transaction confirmed first.",
      tone: "success",
    };
  if (outcome === "pending")
    return { message: "Neither transaction has confirmed yet.", tone: "info" };
  return {
    message: "Status remains uncertain. Nothing was resent.",
    tone: "warning",
  };
}

function copyFeedbackMessage(label: CopyLabel): string {
  if (label === "From") return "Sender address copied";
  if (label === "To") return "Recipient address copied";
  return "Transaction hash copied";
}

function copyFailureMessage(label: CopyLabel): string {
  if (label === "From") return "Sender address could not be copied.";
  if (label === "To") return "Recipient address could not be copied.";
  return "Transaction hash could not be copied.";
}
