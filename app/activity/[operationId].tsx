import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { useSQLiteContext } from "expo-sqlite";
import * as Clipboard from "expo-clipboard";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AccessibilityInfo,
  AppState,
  findNodeHandle,
  Text,
} from "react-native";

import { useActivityDetail } from "../../src/application/useActivityDetail";
import { useEip7702Clearance } from "../../src/application/useEip7702Clearance";
import { ActivityDetailScreen } from "../../src/components/activity/ActivityDetailScreen";
import { useBalancePrivacyPresentation } from "../../src/components/assets/useBalancePrivacyPresentation";
import { useSingleAction } from "../../src/components/useSingleAction";

type CopyLabel = "From" | "To" | "Transaction hash";
const OPERATION_ID = /^txop:[0-9a-f]{32}$/;
const NO_BALANCE_PRIVACY_SCOPES = Object.freeze([]);

export default function ActivityDetailRoute() {
  const database = useSQLiteContext();
  const router = useRouter();
  const copyAction = useSingleAction();
  const params = useLocalSearchParams<{ operationId?: string | string[] }>();
  const titleRef = useRef<Text>(null);
  const focused = useRef(false);
  const appActive = useRef(AppState.currentState === "active");
  const copyGeneration = useRef(0);
  const copyFeedbackTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const [copyFeedback, setCopyFeedback] = useState<CopyLabel>();
  const [copyFailure, setCopyFailure] = useState<string>();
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

  const clearCopyFeedback = useCallback(() => {
    copyGeneration.current += 1;
    if (copyFeedbackTimer.current) {
      clearTimeout(copyFeedbackTimer.current);
      copyFeedbackTimer.current = undefined;
    }
    setCopyFeedback(undefined);
    setCopyFailure(undefined);
  }, []);

  useFocusEffect(
    useCallback(() => {
      focused.current = true;
      const frame = requestAnimationFrame(() => {
        const handle = findNodeHandle(titleRef.current);
        if (handle !== null) AccessibilityInfo.setAccessibilityFocus(handle);
      });
      return () => {
        focused.current = false;
        cancelAnimationFrame(frame);
        clearCopyFeedback();
      };
    }, [clearCopyFeedback]),
  );

  useEffect(() => clearCopyFeedback, [clearCopyFeedback]);

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (nextState) => {
      appActive.current = nextState === "active";
      if (!appActive.current) clearCopyFeedback();
    });
    return () => subscription.remove();
  }, [clearCopyFeedback]);

  const copy = useCallback(async (value: string, label: CopyLabel) => {
    if (!focused.current || !appActive.current) return;
    try {
      const copied = await Clipboard.setStringAsync(value);
      if (!focused.current || !appActive.current) return;
      if (!copied) throw new Error("clipboard-write-failed");
      copyGeneration.current += 1;
      const generation = copyGeneration.current;
      if (copyFeedbackTimer.current) clearTimeout(copyFeedbackTimer.current);
      setCopyFailure(undefined);
      setCopyFeedback(label);
      AccessibilityInfo.announceForAccessibility(copyFeedbackMessage(label));
      copyFeedbackTimer.current = setTimeout(() => {
        if (
          copyGeneration.current === generation &&
          focused.current &&
          appActive.current
        ) {
          setCopyFeedback(undefined);
        }
      }, 1_800);
    } catch {
      if (!focused.current || !appActive.current) return;
      copyGeneration.current += 1;
      if (copyFeedbackTimer.current) {
        clearTimeout(copyFeedbackTimer.current);
        copyFeedbackTimer.current = undefined;
      }
      const message = copyFailureMessage(label);
      setCopyFeedback(undefined);
      setCopyFailure(message);
      AccessibilityInfo.announceForAccessibility(message);
    }
  }, []);

  const onCopy = useCallback(
    (value: string, label: CopyLabel) => {
      copyAction.run(() => copy(value, label));
    },
    [copy, copyAction],
  );
  const onBack = useCallback(() => {
    clearCopyFeedback();
    if (router.canGoBack()) router.back();
    else router.replace("/activity");
  }, [clearCopyFeedback, router]);

  return (
    <ActivityDetailScreen
      eip7702Clearance={clearance}
      {...(copyFeedback === undefined ? {} : { copyFeedback })}
      {...(copyFailure === undefined ? {} : { copyFailure })}
      onBack={onBack}
      onCopy={onCopy}
      onRefresh={detail.refresh}
      snapshot={detail}
      titleRef={titleRef}
      valuesHidden={privacy.accountValuesHidden}
    />
  );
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
