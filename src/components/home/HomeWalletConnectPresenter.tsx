import { useRef, type ComponentRef, type RefObject } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import type { WalletConnectSessionView } from "../../adapters/walletConnect/client";
import type { useWalletConnect } from "../../application/useWalletConnect";
import type { EvmChainConfig } from "../../domain/chain";
import { networkPresentationName } from "../../design/networkPresentation";
import {
  useWrenLargeTextLayout,
  wrenColors,
  wrenSpace,
  wrenTextStyles,
} from "../../design/wren";
import { WrenButton } from "../WrenButton";
import { WrenFactRow, WrenLedgerSection } from "../WrenLedger";
import { WrenNotice } from "../WrenNotice";
import { WrenReviewOverlay } from "../WrenReviewOverlay";
import { WrenSheet } from "../WrenSheet";
import { WrenStateView } from "../WrenStateView";
import { WrenInput } from "../WrenInput";
import { WalletConnectQrScanner } from "../walletConnect";
import {
  grantedWalletConnectValues,
  presentWalletConnectMethods,
  ungrantedWalletConnectValues,
} from "../walletConnect/proposalPresentation";
import {
  formatWalletConnectSessionExpiry,
  presentWalletConnectProposal,
  presentWalletConnectRequester,
  presentWalletConnectSessionPermissions,
} from "../walletConnect/sessionPresentation";

export type HomeWalletConnectSurface = "connections" | "walletconnect" | null;
export type HomeWalletConnectPairingMode = "paste" | "scanner" | "waiting";
export type HomeWalletConnectLauncherRef = RefObject<unknown>;

type Controller = ReturnType<typeof useWalletConnect>;

export function HomeWalletConnectPresenter({
  activeAccountPresent,
  activeSurface,
  canPair,
  configuredChains,
  controller,
  currentTimeSeconds,
  proposalAuthority,
  onApproveProposal,
  onClose,
  onDisconnectAll,
  onDisconnectSession,
  onPair,
  onPairScannedUri,
  onRejectProposal,
  onSetPairingMode,
  onSetPairingUri,
  onSetSurface,
  onShown,
  pairingMode,
  pairingUri,
  routeFocused,
}: Readonly<{
  activeAccountPresent: boolean;
  activeSurface: HomeWalletConnectSurface;
  canPair: boolean;
  configuredChains: readonly EvmChainConfig[];
  controller: Controller;
  currentTimeSeconds: number;
  proposalAuthority: Readonly<{
    readonly revision: number;
    readonly account:
      | Readonly<{
          readonly id: string;
          readonly address: string;
          readonly label: string;
        }>
      | undefined;
  }>;
  onApproveProposal: (
    proposalId: number,
    expected: Readonly<{
      readonly accountId: string;
      readonly revision: number;
    }>,
  ) => void;
  onClose: () => void;
  onDisconnectAll: (launcher: HomeWalletConnectLauncherRef) => void;
  onDisconnectSession: (
    id: string,
    name: string,
    origin: string,
    launcher: HomeWalletConnectLauncherRef,
  ) => void;
  onPair: () => void;
  onPairScannedUri: (uri: string) => Promise<void>;
  onRejectProposal: () => void;
  onSetPairingMode: (mode: HomeWalletConnectPairingMode) => void;
  onSetPairingUri: (uri: string) => void;
  onSetSurface: (surface: Exclude<HomeWalletConnectSurface, null>) => void;
  onShown: () => void;
  pairingMode: HomeWalletConnectPairingMode;
  pairingUri: string;
  routeFocused: boolean;
}>) {
  const proposal = controller.state.proposals[0];
  const proposalPresentation = proposal
    ? presentWalletConnectProposal(proposal)
    : undefined;
  const proposalExpired = proposal
    ? proposal.expiresAt <= currentTimeSeconds
    : false;
  const canApprove =
    !controller.busy &&
    proposal?.compatibleWithCurrentCapabilities === true &&
    !proposal.flaggedAsScam &&
    proposal.verification !== "INVALID" &&
    !proposalExpired &&
    proposalAuthority.account !== undefined &&
    proposal.grantable !== undefined &&
    proposal.grantable.accountId === proposalAuthority.account.id &&
    proposal.grantable.accountAddress === proposalAuthority.account.address &&
    proposalAuthority.revision > 0;
  const grantedMethods = proposal
    ? grantedWalletConnectValues(
        proposal.requestedMethods,
        proposal.grantable?.methods ?? [],
      )
    : [];
  const ungrantedMethods = proposal
    ? ungrantedWalletConnectValues(
        proposal.requestedMethods,
        proposal.grantable?.methods ?? [],
      )
    : [];
  const ungrantedChains = proposal
    ? ungrantedWalletConnectValues(
        proposal.requestedChains,
        proposal.grantable?.chains ?? [],
      )
    : [];
  const presentChains = (chains: readonly string[]) =>
    chains
      .map((chainId) => {
        const chain = configuredChains.find(
          (candidate) => candidate.id === chainId,
        );
        return chain ? networkPresentationName(chain.id, chain.name) : chainId;
      })
      .join(", ") || "None";

  return (
    <>
      <WrenReviewOverlay
        cancelLabel="Decline"
        confirmDisabled={!canApprove}
        confirmLabel="Connect"
        consequence="This grants only the listed session permissions. Wren will still review every signature and transaction."
        onCancel={onRejectProposal}
        onConfirm={() => {
          if (canApprove && proposal && proposalAuthority.account) {
            onApproveProposal(proposal.id, {
              accountId: proposalAuthority.account.id,
              revision: proposalAuthority.revision,
            });
          }
        }}
        pending={controller.busy}
        pendingLabel="Connecting…"
        title={`Connect ${proposalPresentation?.label ?? "app"}?`}
        visible={activeSurface === "connections" && proposal !== undefined}
      >
        {proposal ? (
          <View style={styles.reviewFlow}>
            {proposalPresentation?.url ? (
              <Text selectable style={styles.origin}>
                {proposalPresentation.url}
              </Text>
            ) : null}
            {proposalPresentation?.description ? (
              <Text style={styles.body}>
                {proposalPresentation.description}
              </Text>
            ) : null}
            <WrenLedgerSection title="Requested access">
              <WrenFactRow
                label="Account"
                value={
                  proposalAuthority.account?.label ?? "No selected account"
                }
              />
              <WrenFactRow
                label="Full address"
                value={proposalAuthority.account?.address ?? "Not available"}
                valueRole="technical"
              />
              <WrenFactRow label="Scope" value="This account only" />
              <WrenFactRow
                label="Networks"
                value={presentChains(proposal.requestedChains)}
              />
              <WrenFactRow
                label="Methods"
                value={presentWalletConnectMethods(proposal.requestedMethods)}
                valueRole="technical"
              />
              <WrenFactRow
                label="Wren will grant"
                value={presentWalletConnectMethods(grantedMethods)}
                valueRole="technical"
              />
              <WrenFactRow
                emphasis={
                  proposal.verification === "VALID" ? "positive" : "warning"
                }
                label="Domain check"
                value={
                  proposal.verification === "VALID"
                    ? "Domain checked"
                    : "Could not verify"
                }
              />
              <WrenFactRow
                label="Expires"
                value={formatWalletConnectSessionExpiry(proposal.expiresAt)}
              />
            </WrenLedgerSection>
            {ungrantedChains.length > 0 || ungrantedMethods.length > 0 ? (
              <WrenNotice
                message={[
                  ...ungrantedChains.map((value) =>
                    value.startsWith("eip155:")
                      ? presentChains([value])
                      : value,
                  ),
                  ...ungrantedMethods.map((value) =>
                    presentWalletConnectMethods([value]),
                  ),
                ].join(", ")}
                title="Not granted"
                tone="warning"
              />
            ) : null}
            {proposal.flaggedAsScam ? (
              <WrenNotice
                message="WalletConnect flagged this domain as a scam. Blocked."
                title="Blocked request"
                tone="danger"
              />
            ) : proposal.verification === "INVALID" ? (
              <WrenNotice
                message="The request does not match the claimed domain. Blocked."
                title="Domain mismatch"
                tone="danger"
              />
            ) : proposal.verification === "UNKNOWN" ? (
              <WrenNotice
                message="Review the full origin before connecting."
                title="Origin not verified"
                tone="uncertain"
              />
            ) : null}
            {proposalExpired ? (
              <WrenNotice
                message="Reject it and scan a new request."
                title="Request expired"
                tone="danger"
              />
            ) : null}
            {!proposal.compatibleWithCurrentCapabilities ? (
              <WrenNotice
                message="This request includes permissions Wren cannot grant. Review Not granted above, then decline and try again with a compatible request."
                title="Unsupported request"
                tone="warning"
              />
            ) : null}
            {controller.state.message ? (
              <Text accessibilityRole="alert" style={styles.error}>
                {controller.state.message}
              </Text>
            ) : null}
          </View>
        ) : null}
      </WrenReviewOverlay>

      <WrenSheet
        dismissDisabled={controller.busy}
        onClose={onClose}
        onShown={onShown}
        title={
          activeSurface === "connections" ? "Connected apps" : "WalletConnect"
        }
        visible={
          activeSurface === "walletconnect" ||
          (activeSurface === "connections" && proposal === undefined)
        }
      >
        {activeSurface === "connections" ? (
          <ConnectedSessions
            configuredChains={configuredChains}
            controller={controller}
            onConnect={() => {
              onSetPairingMode("scanner");
              onSetSurface("walletconnect");
            }}
            onDisconnectAll={onDisconnectAll}
            onDisconnectSession={onDisconnectSession}
          />
        ) : activeSurface === "walletconnect" ? (
          <PairingContent
            activeAccountPresent={activeAccountPresent}
            canPair={canPair}
            controller={controller}
            focused={routeFocused}
            onClose={onClose}
            onPair={onPair}
            onPairScannedUri={onPairScannedUri}
            onSetPairingMode={onSetPairingMode}
            onSetPairingUri={onSetPairingUri}
            pairingMode={pairingMode}
            pairingUri={pairingUri}
          />
        ) : null}
      </WrenSheet>
    </>
  );
}

function ConnectedSessions({
  configuredChains,
  controller,
  onConnect,
  onDisconnectAll,
  onDisconnectSession,
}: Readonly<{
  configuredChains: readonly EvmChainConfig[];
  controller: Controller;
  onConnect: () => void;
  onDisconnectAll: (launcher: HomeWalletConnectLauncherRef) => void;
  onDisconnectSession: (
    id: string,
    name: string,
    origin: string,
    launcher: HomeWalletConnectLauncherRef,
  ) => void;
}>) {
  const disconnectAllLauncher = useRef<ComponentRef<typeof Pressable>>(null);
  if (controller.state.status === "starting") {
    return (
      <WrenStateView
        kind="loading"
        message="Starting WalletConnect…"
        title="Starting…"
      />
    );
  }
  if (controller.state.status === "disabled") {
    return (
      <WrenStateView
        kind="empty"
        message="WalletConnect is not configured in this build."
        title="Not configured"
      />
    );
  }
  if (controller.state.status === "error") {
    return (
      <WrenStateView
        actionLabel="Try again"
        kind="error"
        message="Could not load connected apps."
        onAction={controller.retryStart}
        title="WalletConnect unavailable"
      />
    );
  }
  return (
    <View style={styles.sessionFlow}>
      {controller.state.sessions === 0 ? (
        <WrenStateView
          actionLabel="Connect an app"
          kind="empty"
          message="Scan a WalletConnect QR code or paste its URI."
          onAction={onConnect}
          title="No connected apps"
        />
      ) : (
        <>
          {controller.state.sessionViews.map((session) => (
            <SessionPermissionRow
              configuredChains={configuredChains}
              disconnectBusy={controller.busy}
              key={session.id}
              onDisconnect={(launcher) =>
                onDisconnectSession(
                  session.id,
                  session.name,
                  session.url,
                  launcher,
                )
              }
              session={session}
            />
          ))}
          <WrenButton
            ref={disconnectAllLauncher}
            accessibilityHint="Opens a review before disconnecting every app"
            disabled={controller.busy}
            label="Disconnect all"
            onPress={() => onDisconnectAll(disconnectAllLauncher)}
            variant="secondary"
          />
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

function PairingContent({
  activeAccountPresent,
  canPair,
  controller,
  focused,
  onClose,
  onPair,
  onPairScannedUri,
  onSetPairingMode,
  onSetPairingUri,
  pairingMode,
  pairingUri,
}: Readonly<{
  activeAccountPresent: boolean;
  canPair: boolean;
  controller: Controller;
  focused: boolean;
  onClose: () => void;
  onPair: () => void;
  onPairScannedUri: (uri: string) => Promise<void>;
  onSetPairingMode: (mode: HomeWalletConnectPairingMode) => void;
  onSetPairingUri: (uri: string) => void;
  pairingMode: HomeWalletConnectPairingMode;
  pairingUri: string;
}>) {
  const largeText = useWrenLargeTextLayout();
  if (controller.state.status === "starting") {
    return (
      <WrenStateView
        kind="loading"
        message="Starting WalletConnect…"
        title="Starting…"
      />
    );
  }
  if (controller.state.status === "disabled") {
    return (
      <WrenStateView
        kind="empty"
        message="WalletConnect is not configured in this build."
        title="Not configured"
      />
    );
  }
  if (controller.state.status === "error") {
    return (
      <WrenStateView
        actionLabel="Try again"
        kind="error"
        message="Could not start WalletConnect."
        onAction={controller.retryStart}
        title="WalletConnect unavailable"
      />
    );
  }
  if (!activeAccountPresent) {
    return (
      <WrenStateView
        kind="empty"
        message="Add an account before connecting."
        title="No account"
      />
    );
  }
  if (pairingMode === "scanner") {
    return (
      <View style={styles.pairingFlow}>
        <WalletConnectQrScanner
          focused={focused}
          onCancel={onClose}
          onPaired={() => onSetPairingMode("waiting")}
          onPairingFailed={() => onSetPairingMode("waiting")}
          onPairingUri={onPairScannedUri}
          visible
        />
        <WrenButton
          label="Paste URI instead"
          onPress={() => onSetPairingMode("paste")}
          variant="secondary"
        />
      </View>
    );
  }
  if (pairingMode === "waiting") {
    const recoverable =
      controller.state.pairing.milestone === "proposal-timeout" ||
      controller.state.pairing.milestone === "failed";
    return (
      <View style={styles.pairingFlow}>
        <WrenNotice
          message={
            controller.state.message ??
            "Keep Wren open while the app sends its connection request."
          }
          tone={recoverable ? "warning" : "pending"}
          title={recoverable ? "No request arrived" : "Waiting for request"}
        />
        <View
          style={[
            styles.pairingRecoveryActions,
            largeText && styles.pairingRecoveryActionsLargeText,
          ]}
        >
          {recoverable ? (
            <>
              <WrenButton
                label="Scan again"
                onPress={() => onSetPairingMode("scanner")}
                style={styles.pairingRecoveryAction}
              />
              <WrenButton
                label="Paste URI"
                onPress={() => onSetPairingMode("paste")}
                style={styles.pairingRecoveryAction}
                variant="secondary"
              />
            </>
          ) : null}
        </View>
        <Pressable
          accessibilityRole="button"
          hitSlop={8}
          onPress={onClose}
          style={({ pressed }) => [
            styles.pairingClose,
            pressed && styles.pairingClosePressed,
          ]}
        >
          <Text style={styles.pairingCloseText}>Close</Text>
        </Pressable>
      </View>
    );
  }
  return (
    <View style={styles.pairingFlow}>
      <WrenInput
        editable={!controller.busy}
        label="WalletConnect URI"
        onChangeText={onSetPairingUri}
        placeholder="wc:…"
        value={pairingUri}
        valueRole="technical"
      />
      <WrenButton
        busy={controller.busy}
        busyLabel="Connecting…"
        disabled={!canPair}
        label="Connect"
        onPress={onPair}
      />
      <WrenButton
        disabled={controller.busy}
        label="Scan QR code"
        onPress={() => onSetPairingMode("scanner")}
        variant="secondary"
      />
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
  onDisconnect: (launcher: HomeWalletConnectLauncherRef) => void;
  session: WalletConnectSessionView;
}>) {
  const disconnectLauncher = useRef<ComponentRef<typeof Pressable>>(null);
  const permissions = presentWalletConnectSessionPermissions(
    session,
    configuredChains,
  );
  const requester = presentWalletConnectRequester({
    label: session.name,
    url: session.url,
  });
  return (
    <WrenLedgerSection title={requester.label}>
      <WrenFactRow
        label="Origin"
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
            label="Methods"
            value={permissions.methods}
            valueRole="technical"
          />
        </>
      ) : (
        <WrenFactRow
          emphasis="warning"
          label="Permissions"
          value="Not reported"
        />
      )}
      <WrenFactRow label="Expires" value={permissions.expires} />
      <WrenButton
        ref={disconnectLauncher}
        disabled={disconnectBusy}
        label={`Disconnect ${requester.label}`}
        onPress={() => onDisconnect(disconnectLauncher)}
        variant="secondary"
      />
    </WrenLedgerSection>
  );
}

const styles = StyleSheet.create({
  reviewFlow: { gap: wrenSpace[4] },
  sessionFlow: { gap: wrenSpace[3] },
  pairingFlow: { gap: wrenSpace[3] },
  pairingRecoveryActions: { flexDirection: "row", gap: wrenSpace[2] },
  pairingRecoveryActionsLargeText: { flexDirection: "column" },
  pairingRecoveryAction: { flex: 1 },
  pairingClose: {
    alignItems: "center",
    alignSelf: "center",
    justifyContent: "center",
    minHeight: 48,
    minWidth: 72,
  },
  pairingClosePressed: { opacity: 0.68 },
  pairingCloseText: { ...wrenTextStyles.small, color: wrenColors.gold },
  origin: { ...wrenTextStyles.mono, color: wrenColors.textMuted },
  body: { ...wrenTextStyles.body, color: wrenColors.textSecondary },
  error: { ...wrenTextStyles.small, color: wrenColors.danger },
});
