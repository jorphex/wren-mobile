import { useGlobalSearchParams, usePathname, useSegments } from "expo-router";
import { type ReactElement, useEffect, useState } from "react";
import { Animated, StyleSheet, View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import type { WalletConnectTransactionFeedback } from "../../adapters/walletConnect/client";
import { useForegroundActivityDetail } from "../../application/useActivityDetail";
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
import { usePublicDatabase } from "../PublicDatabaseProvider";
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
  const insets = useSafeAreaInsets();
  const { fontScale } = useWindowDimensions();
  const reduceMotion = useWrenReducedMotion();
  if (covered || !accountId) return null;

  const activityOperationId =
    route === "activity/[operationId]" ? operationId : undefined;
  const { confirmation, transactionFeedback } = controller.state;
  const viewingTransaction =
    activityOperationId !== undefined &&
    transactionFeedback?.operationId === activityOperationId;
  const feedback =
    transactionFeedback?.accountId === accountId
      ? transactionFeedback
      : undefined;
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
                : `Signing network set to ${networkName(confirmed.chainId)}`
            }
            tone="success"
            style={styles.confirmation}
          />
        ) : null}
      </WalletConnectToast>
      {viewingTransaction ? null : (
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
              onDismiss={() => controller.dismissTransactionFeedback(feedback)}
              onOpenOperation={(id) =>
                navigateOnce({
                  pathname: "/activity/[operationId]",
                  params: { operationId: id },
                })
              }
            />
          ) : null}
        </WalletConnectToast>
      )}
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
  const tracking =
    feedback.phase === "submitted" || feedback.phase === "uncertain";
  const database = usePublicDatabase();
  const detail = useForegroundActivityDetail(
    database,
    tracking ? operationId : undefined,
  );
  const receipt = detail.phase === "ready" ? detail.detail.receipt : null;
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
      title: "Transaction submitted",
      message: `Waiting for confirmation on ${network}.`,
      tone: "success",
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
    confirmed: {
      title: "Transaction confirmed",
      message: `Receipt received on ${network}.`,
      tone: "success",
    },
    reverted: {
      title: `Transaction failed on ${network}`,
      message: "The network recorded a failed transaction.",
      tone: "warning",
    },
  } satisfies Record<
    WalletConnectTransactionFeedback["phase"] | "confirmed" | "reverted",
    Readonly<{
      title: string;
      message: string | undefined;
      tone: WrenNoticeTone;
    }>
  >;
  const phase = receipt
    ? receipt.status === 1
      ? "confirmed"
      : "reverted"
    : feedback.phase;
  const { title, message, tone } = presentation[phase];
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
