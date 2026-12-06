import { useGlobalSearchParams, usePathname, useSegments } from "expo-router";
import {
  type ReactElement,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  Animated,
  AppState,
  type AppStateStatus,
  StyleSheet,
  View,
  useWindowDimensions,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import type { WalletConnectTransactionFeedback } from "../../adapters/walletConnect/client";
import type { useWalletConnect } from "../../application/useWalletConnect";
import type { EvmChainConfig } from "../../domain/chain";
import { networkPresentationName } from "../../design/networkPresentation";
import {
  useWrenReducedMotion,
  wrenColors,
  wrenMotion,
  wrenSpace,
  wrenTabBarContentHeight,
} from "../../design/wren";
import { useAppPrivacyCovered } from "../privacy/AppPrivacyCover";
import { useSingleNavigation } from "../useSingleNavigation";
import { WrenHeaderAction } from "../WrenHeaderAction";
import { WrenNotice, type WrenNoticeTone } from "../WrenNotice";

export function WalletConnectFeedback({
  accountId,
  configuredChains,
  controller,
  walletActionShelfHeight,
}: Readonly<{
  accountId: string | undefined;
  configuredChains: readonly EvmChainConfig[];
  walletActionShelfHeight: number;
  controller: Pick<
    ReturnType<typeof useWalletConnect>,
    "state" | "dismissTransactionFeedback"
  >;
}>) {
  const covered = useAppPrivacyCovered();
  const route = useSegments().join("/");
  const walletRoute = usePathname() === "/";
  const { operationId } = useGlobalSearchParams<{ operationId?: string }>();
  const navigateOnce = useSingleNavigation();
  const onActivityDetail = route === "activity/[operationId]";
  const openOperation = useCallback(
    (id: string) =>
      navigateOnce(
        {
          pathname: "/activity/[operationId]",
          params: { operationId: id },
        },
        onActivityDetail ? { replace: true } : undefined,
      ),
    [navigateOnce, onActivityDetail],
  );
  const insets = useSafeAreaInsets();
  const { fontScale } = useWindowDimensions();
  const reduceMotion = useWrenReducedMotion();

  const activityOperationId =
    route === "activity/[operationId]" ? operationId : undefined;
  const { confirmation, transactionFeedback } = controller.state;
  const feedback =
    transactionFeedback?.accountId === accountId
      ? transactionFeedback
      : undefined;
  const feedbackOperationId = feedback?.operationId;
  const attemptedOperationId = useRef<string | undefined>(undefined);
  const [presentedOperationId, setPresentedOperationId] = useState<string>();
  const viewingTransaction =
    feedbackOperationId !== undefined &&
    feedbackOperationId === activityOperationId;
  if (viewingTransaction && presentedOperationId !== feedbackOperationId) {
    setPresentedOperationId(feedbackOperationId);
  }
  const overlayVisible = Boolean(
    controller.state.safeMethodReview ||
    controller.state.guardrailWarning ||
    controller.state.chainSwitch,
  );
  const showTransactionToast =
    !viewingTransaction &&
    !(overlayVisible && feedback?.phase === "preparing") &&
    (!feedbackOperationId || presentedOperationId !== feedbackOperationId);
  const { dismissTransactionFeedback } = controller;
  useEffect(() => {
    if (
      !feedbackOperationId ||
      attemptedOperationId.current === feedbackOperationId
    )
      return;
    if (viewingTransaction) {
      attemptedOperationId.current = feedbackOperationId;
      return;
    }
    if (covered) return;
    const openWhenActive = (state: AppStateStatus | null) => {
      if (
        state !== "active" ||
        attemptedOperationId.current === feedbackOperationId
      )
        return;
      attemptedOperationId.current = feedbackOperationId;
      openOperation(feedbackOperationId);
    };
    if (AppState.currentState === "active") {
      openWhenActive("active");
      return;
    }
    const subscription = AppState.addEventListener("change", openWhenActive);
    openWhenActive(AppState.currentState);
    return () => subscription.remove();
  }, [covered, feedbackOperationId, openOperation, viewingTransaction]);
  if (covered || !accountId) return null;

  const confirmed =
    confirmation?.accountId === accountId ? confirmation : undefined;

  const networkName = (chainId: string) =>
    networkPresentationName(
      chainId,
      configuredChains.find((chain) => chain.id === chainId)?.name ?? chainId,
    );
  return (
    <View
      key={accountId}
      pointerEvents="box-none"
      style={[
        styles.overlay,
        {
          bottom:
            insets.bottom +
            wrenTabBarContentHeight(fontScale) +
            (walletRoute ? walletActionShelfHeight : 0) +
            wrenSpace[3],
          left: insets.left + wrenSpace[4],
          right: insets.right + wrenSpace[4],
        },
      ]}
    >
      <WalletConnectToast reduceMotion={reduceMotion}>
        {confirmed ? (
          <WrenNotice
            title={
              confirmed.kind === "connection"
                ? `Connected to ${confirmed.app}`
                : `WalletConnect signing on ${networkName(confirmed.chainId)}`
            }
            tone="success"
            style={styles.confirmation}
          />
        ) : null}
      </WalletConnectToast>
      {showTransactionToast ? (
        <WalletConnectToast
          interactive={
            feedback?.phase !== "preparing" && feedback?.phase !== "submitting"
          }
          reduceMotion={reduceMotion}
        >
          {feedback ? (
            <WalletConnectTransactionNotice
              key={feedback.operationId ?? feedback.phase}
              feedback={feedback}
              network={networkName(feedback.chainId)}
              onDismiss={() => dismissTransactionFeedback(feedback)}
              onOpenOperation={openOperation}
            />
          ) : null}
        </WalletConnectToast>
      ) : null}
    </View>
  );
}

function WalletConnectToast({
  children,
  interactive = false,
  reduceMotion,
}: Readonly<{
  children: ReactElement | null;
  interactive?: boolean;
  reduceMotion: boolean;
}>) {
  const visible = children !== null;
  const [retained, setRetained] = useState(children);
  const [opacity] = useState(() => new Animated.Value(0));

  useEffect(() => {
    if (!children) return;
    const frame = requestAnimationFrame(() => setRetained(children));
    return () => cancelAnimationFrame(frame);
  }, [children]);

  useEffect(() => {
    const animation = Animated.timing(opacity, {
      toValue: visible ? 1 : 0,
      duration: reduceMotion ? 0 : wrenMotion.standard,
      useNativeDriver: true,
      isInteraction: false,
    });
    animation.start(({ finished }) => {
      if (finished && !visible) setRetained(null);
    });
    return () => animation.stop();
  }, [opacity, reduceMotion, visible]);

  const content = children ?? (reduceMotion ? null : retained);
  if (!content) return null;
  return (
    <Animated.View
      accessibilityElementsHidden={!visible}
      importantForAccessibility={visible ? "auto" : "no-hide-descendants"}
      pointerEvents={visible && interactive ? "auto" : "none"}
      style={[styles.toast, { opacity: reduceMotion ? 1 : opacity }]}
    >
      {content}
    </Animated.View>
  );
}

function WalletConnectTransactionNotice({
  feedback,
  network,
  onDismiss,
  onOpenOperation,
}: Readonly<{
  feedback: WalletConnectTransactionFeedback;
  network: string;
  onDismiss: () => void;
  onOpenOperation: (operationId: string) => void;
}>) {
  const operationId = feedback.operationId;
  const presentation = {
    preparing: {
      title: `Preparing on ${network}`,
      message: "Checking the transaction and fees.",
      tone: "pending",
    },
    submitting: {
      title: `Submitting to ${network}`,
      message: "Waiting for the network to accept the signed transaction.",
      tone: "pending",
    },
    submitted: {
      title: `Submitted on ${network}`,
      message: undefined,
      tone: "success",
    },
    signed: {
      title: "Signed",
      message: undefined,
      tone: "success",
    },
    expired: {
      title: "Review expired",
      message: feedback.message ?? "Nothing was signed.",
      tone: "warning",
    },
    uncertain: {
      title: `Submission uncertain on ${network}`,
      message: feedback.message,
      tone: "uncertain",
    },
    failed: {
      title: `Transaction failed on ${network}`,
      message: feedback.message,
      tone: "warning",
    },
  } satisfies Record<
    WalletConnectTransactionFeedback["phase"],
    Readonly<{
      title: string;
      message: string | undefined;
      tone: WrenNoticeTone;
    }>
  >;
  const { title, message, tone } = presentation[feedback.phase];
  const canDismiss = tone !== "pending";

  return (
    <WrenNotice
      {...(message ? { message } : {})}
      title={title}
      tone={tone}
      trailing={
        canDismiss ? (
          <WrenHeaderAction
            accessibilityLabel="Dismiss WalletConnect notification"
            icon="close"
            onPress={onDismiss}
          />
        ) : null
      }
    >
      {canDismiss && operationId ? (
        <View style={styles.action}>
          <WrenHeaderAction
            accessibilityLabel="View transaction"
            label="View transaction"
            onPress={() => onOpenOperation(operationId)}
          />
        </View>
      ) : null}
    </WrenNotice>
  );
}

const styles = StyleSheet.create({
  overlay: {
    alignItems: "center",
    gap: wrenSpace[2],
    position: "absolute",
    zIndex: 1,
  },
  toast: {
    maxWidth: 420,
    width: "100%",
  },
  confirmation: {
    alignItems: "center",
    borderColor: wrenColors.mossBorder,
    paddingVertical: wrenSpace[2],
  },
  action: { alignItems: "flex-start" },
});
