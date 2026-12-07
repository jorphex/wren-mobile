import { useFocusEffect } from "expo-router";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ComponentRef,
  type RefObject,
} from "react";
import {
  AccessibilityInfo,
  AppState,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";

import type { WalletConnectSessionView } from "../../adapters/walletConnect/client";
import type { useWalletConnect } from "../../application/useWalletConnect";
import type { EvmChainConfig } from "../../domain/chain";
import { wrenColors, wrenSpace, wrenTextStyles } from "../../design/wren";
import { useSingleAction } from "../useSingleAction";
import { WrenActionShelf } from "../WrenActionShelf";
import { WrenButton } from "../WrenButton";
import { WrenEmptyState } from "../WrenEmptyState";
import { WrenFactRow, WrenLedgerSection } from "../WrenLedger";
import { WrenNotice } from "../WrenNotice";
import { WrenReviewOverlay } from "../WrenReviewOverlay";
import { WrenStateView } from "../WrenStateView";
import {
  presentWalletConnectRequester,
  presentWalletConnectSessionPermissions,
} from "./sessionPresentation";

type Controller = ReturnType<typeof useWalletConnect>;
type LauncherRef = RefObject<unknown>;

export function useWalletConnectDisconnect(controller: Controller) {
  const [reviewVisible, setReviewVisible] = useState(false);
  const [status, setStatus] = useState<string>();
  const reviewOpen = useRef(false);
  const restoreTarget = useRef<unknown>(null);
  const statusTarget = useRef<ComponentRef<typeof View>>(null);
  const actionFlight = useSingleAction();

  const closeReview = useCallback(() => {
    reviewOpen.current = false;
    setReviewVisible(false);
    actionFlight.release();
  }, [actionFlight]);
  useFocusEffect(useCallback(() => closeReview, [closeReview]));
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (nextState) => {
      if (nextState !== "active") closeReview();
    });
    return () => subscription.remove();
  }, [closeReview]);

  const announceSuccess = (message: string) => {
    setStatus(message);
    if (AppState.currentState === "active") {
      AccessibilityInfo.announceForAccessibility(message);
    }
  };

  const onDisconnectSession = (id: string, name: string, origin: string) => {
    if (controller.busy || reviewOpen.current) return;
    const requester = presentWalletConnectRequester({
      label: name,
      url: origin,
    });
    actionFlight.run(async () => {
      setStatus(undefined);
      try {
        await controller.disconnectSession(id);
        announceSuccess(`${requester.label} disconnected.`);
      } catch {
        // The controller owns the user-facing failure state.
      }
    });
  };

  const onDisconnectAll = (launcher: LauncherRef) => {
    if (
      controller.busy ||
      controller.state.sessions === 0 ||
      reviewOpen.current
    )
      return;
    actionFlight.run(() => {
      reviewOpen.current = true;
      setStatus(undefined);
      restoreTarget.current = launcher.current;
      setReviewVisible(true);
      actionFlight.release();
    });
  };

  return {
    sessionProps: {
      disconnectStatus: status,
      disconnectStatusTarget: statusTarget,
      onDisconnectAll,
      onDisconnectSession,
    },
    reviewProps: {
      ...(status ? { dismissRestoreFocusRef: statusTarget } : {}),
      onCancel: () => {
        if (!controller.busy) closeReview();
      },
      onConfirm: async () => {
        if (!reviewOpen.current || controller.busy) return;
        try {
          await controller.disconnectAllSessions();
          announceSuccess("All apps disconnected.");
        } catch {
          // The controller owns the user-facing failure state.
        } finally {
          closeReview();
        }
      },
      pending: controller.busy,
      restoreFocusRef: restoreTarget,
      visible: reviewVisible,
    },
    clearStatus: () => setStatus(undefined),
  };
}

export function WalletConnectDisconnectReview(
  props: ReturnType<typeof useWalletConnectDisconnect>["reviewProps"],
) {
  return (
    <WrenReviewOverlay
      {...props}
      confirmLabel="Disconnect all"
      consequence="Every WalletConnect session for this account will end. Apps must connect again to request access."
      kind="destructive"
      pendingLabel="Disconnecting…"
      title="Disconnect all apps?"
    />
  );
}

const emptyConnectionsImage =
  require("../../../assets/ui/empty-connections-v15.png") as number;

export function ConnectedSessions({
  configuredChains,
  controller,
  disconnectStatus,
  disconnectStatusTarget,
  onConnect,
  onDisconnectAll,
  onDisconnectSession,
  signingAccountPresent,
}: Readonly<{
  configuredChains: readonly EvmChainConfig[];
  controller: Controller;
  disconnectStatus: string | undefined;
  disconnectStatusTarget: RefObject<unknown>;
  onConnect: () => void;
  onDisconnectAll: (launcher: LauncherRef) => void;
  onDisconnectSession: (id: string, name: string, origin: string) => void;
  signingAccountPresent: boolean;
}>) {
  const disconnectAllLauncher = useRef<ComponentRef<typeof Pressable>>(null);
  if (controller.state.status === "starting") {
    return (
      <WrenStateView
        compact
        kind="loading"
        message="Getting ready to connect apps."
        title="Starting WalletConnect"
      />
    );
  }
  if (controller.state.status === "disabled") {
    return (
      <WrenStateView
        compact
        kind="empty"
        message="WalletConnect isn’t available in this version of Wren."
        title="WalletConnect unavailable"
      />
    );
  }
  if (controller.state.status === "error") {
    return (
      <WrenStateView
        compact
        actionLabel="Try again"
        kind="error"
        message="Could not load connected apps."
        onAction={controller.retryStart}
        title="WalletConnect unavailable"
      />
    );
  }
  return (
    <View
      accessibilityLiveRegion="polite"
      ref={disconnectStatusTarget as RefObject<View>}
      style={styles.sessionFlow}
    >
      {disconnectStatus ? (
        <WrenNotice message={disconnectStatus} title="Connection updated" />
      ) : null}
      {controller.state.sessions === 0 ? (
        signingAccountPresent ? (
          <WrenEmptyState
            action={<WrenButton label="Connect an app" onPress={onConnect} />}
            image={emptyConnectionsImage}
            imageStyle={styles.emptyArtwork}
            message="Scan a WalletConnect QR code or paste a connection link."
            title="No connected apps"
          />
        ) : (
          <WrenEmptyState
            image={emptyConnectionsImage}
            imageStyle={styles.emptyArtwork}
            message="Select a signing account to connect an app."
            title="Signing account required"
          />
        )
      ) : (
        <>
          {controller.state.sessionViews.map((session) => (
            <SessionPermissionRow
              configuredChains={configuredChains}
              disconnectBusy={controller.busy}
              key={session.id}
              onDisconnect={() =>
                onDisconnectSession(session.id, session.name, session.url)
              }
              session={session}
            />
          ))}
          <WrenActionShelf>
            <WrenButton
              disabled={controller.busy || !signingAccountPresent}
              label="Connect another"
              onPress={onConnect}
              variant="secondary"
            />
            <WrenButton
              ref={disconnectAllLauncher}
              accessibilityHint="Opens a review before disconnecting every app"
              disabled={controller.busy}
              label="Disconnect all"
              onPress={() => onDisconnectAll(disconnectAllLauncher)}
              variant="secondary"
            />
          </WrenActionShelf>
        </>
      )}
      {controller.state.message ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {controller.state.message}
        </Text>
      ) : null}
    </View>
  );
}

function SessionPermissionRow({
  configuredChains,
  disconnectBusy,
  onDisconnect,
  session,
}: Readonly<{
  configuredChains: readonly EvmChainConfig[];
  disconnectBusy: boolean;
  onDisconnect: () => void;
  session: WalletConnectSessionView;
}>) {
  const permissions = presentWalletConnectSessionPermissions(
    session,
    configuredChains,
  );
  const requester = presentWalletConnectRequester({
    label: session.name,
    url: session.url,
  });
  return (
    <WrenLedgerSection
      footer={
        <WrenButton
          accessibilityLabel={`Disconnect ${requester.label}`}
          disabled={disconnectBusy}
          label="Disconnect"
          onPress={onDisconnect}
          style={styles.disconnect}
          variant="danger-text"
        />
      }
      title={requester.label}
    >
      <WrenFactRow
        label="Website"
        value={requester.url || "Not provided"}
        valueRole="technical"
      />
      {session.permissionsAvailable ? (
        <>
          <WrenFactRow
            label="Account"
            value={permissions.account}
            valueRole="technical"
          />
          <WrenFactRow label="Networks" value={permissions.networks} />
          <WrenFactRow
            label="Permissions"
            value={permissions.methods}
            valueRole="technical"
          />
        </>
      ) : (
        <WrenFactRow
          emphasis="warning"
          label="Permissions"
          value="Not provided"
        />
      )}
      <WrenFactRow label="Expires" value={permissions.expires} />
    </WrenLedgerSection>
  );
}

const styles = StyleSheet.create({
  disconnect: { alignSelf: "flex-start" },
  emptyArtwork: { height: 72, width: 176 },
  sessionFlow: { gap: wrenSpace[3] },
  error: { ...wrenTextStyles.small, color: wrenColors.danger },
});
