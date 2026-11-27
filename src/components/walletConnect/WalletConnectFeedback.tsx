import { useGlobalSearchParams, useSegments } from "expo-router";
import { StyleSheet } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import type { WalletConnectTransactionFeedback } from "../../adapters/walletConnect/client";
import { useForegroundActivityDetail } from "../../application/useActivityDetail";
import type { useWalletConnect } from "../../application/useWalletConnect";
import type { EvmChainConfig } from "../../domain/chain";
import { networkPresentationName } from "../../design/networkPresentation";
import { wrenColors, wrenSpace } from "../../design/wren";
import { useAppPrivacyCovered } from "../privacy/AppPrivacyCover";
import { usePublicDatabase } from "../PublicDatabaseProvider";
import { useSingleNavigation } from "../useSingleNavigation";
import { WrenActionShelf } from "../WrenActionShelf";
import { WrenButton } from "../WrenButton";
import { WrenNotice, type WrenNoticeTone } from "../WrenNotice";

export function WalletConnectFeedback({
  accountId,
  configuredChains,
  controller,
}: Readonly<{
  accountId: string | undefined;
  configuredChains: readonly EvmChainConfig[];
  controller: Pick<
    ReturnType<typeof useWalletConnect>,
    "state" | "dismissTransactionFeedback"
  >;
}>) {
  const covered = useAppPrivacyCovered();
  const route = useSegments().join("/");
  const { operationId } = useGlobalSearchParams<{ operationId?: string }>();
  const navigateOnce = useSingleNavigation();
  const activityOperationId =
    route === "activity/[operationId]" ? operationId : undefined;
  const { confirmation, transactionFeedback } = controller.state;
  const feedback =
    transactionFeedback?.accountId === accountId &&
    (activityOperationId === undefined ||
      transactionFeedback?.operationId !== activityOperationId)
      ? transactionFeedback
      : undefined;
  const confirmed =
    confirmation?.accountId === accountId ? confirmation : undefined;
  if (covered || (!confirmed && !feedback)) return null;

  const networkName = (chainId: string) =>
    networkPresentationName(
      chainId,
      configuredChains.find((chain) => chain.id === chainId)?.name ?? chainId,
    );
  return (
    <SafeAreaView edges={["left", "right", "bottom"]} style={styles.feedback}>
      {confirmed ? (
        <WrenNotice
          title={
            confirmed.kind === "connection"
              ? `Connected to ${confirmed.app}`
              : `Signing network set to ${networkName(confirmed.chainId)}`
          }
          tone="success"
        />
      ) : null}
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
    </SafeAreaView>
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

  return (
    <WrenNotice {...(message ? { message } : {})} title={title} tone={tone}>
      {tone !== "pending" ? (
        <WrenActionShelf>
          {operationId ? (
            <WrenButton
              label="View transaction"
              onPress={() => onOpenOperation(operationId)}
              variant="secondary"
            />
          ) : null}
          <WrenButton label="Dismiss" onPress={onDismiss} variant="secondary" />
        </WrenActionShelf>
      ) : null}
    </WrenNotice>
  );
}

const styles = StyleSheet.create({
  feedback: {
    backgroundColor: wrenColors.walletCanvas,
    flexShrink: 0,
    gap: wrenSpace[2],
    paddingHorizontal: wrenSpace[4],
    paddingVertical: wrenSpace[2],
  },
});
