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
import { WrenActionShelf } from "../WrenActionShelf";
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
  disconnectStatus,
  disconnectStatusTarget,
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
  signingAccountPresent,
}: Readonly<{
  activeAccountPresent: boolean;
  activeSurface: HomeWalletConnectSurface;
  canPair: boolean;
  configuredChains: readonly EvmChainConfig[];
  controller: Controller;
  currentTimeSeconds: number;
  disconnectStatus: string | undefined;
  disconnectStatusTarget: RefObject<unknown>;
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
  signingAccountPresent: boolean;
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
  const notGranted = [
    ...ungrantedChains.map((value) =>
      value.startsWith("eip155:") ? presentChains([value]) : value,
    ),
    ...ungrantedMethods.map((value) => presentWalletConnectMethods([value])),
  ];
  const notGrantedText =
    notGranted.length > 0 ? ` Not granted: ${notGranted.join(", ")}.` : "";
  const proposalNotice = !proposal
    ? undefined
    : proposal.flaggedAsScam
      ? {
          message: `WalletConnect flagged this domain as a scam.${notGrantedText}`,
          title: "Blocked request",
          tone: "danger" as const,
        }
      : proposal.verification === "INVALID"
        ? {
            message: `The request does not match the claimed domain.${notGrantedText}`,
            title: "Domain mismatch",
            tone: "danger" as const,
          }
        : proposalExpired
          ? {
              message: `Decline it and scan a new request.${notGrantedText}`,
              title: "Request expired",
              tone: "danger" as const,
            }
          : !proposal.compatibleWithCurrentCapabilities
            ? {
                message: `Wren cannot grant all requested permissions. Decline this request.${notGrantedText}`,
                title: "Unsupported request",
                tone: "warning" as const,
              }
            : proposal.verification === "UNKNOWN"
              ? {
                  message: `Review the full origin before connecting.${notGrantedText}`,
                  title: "Origin not verified",
                  tone: "uncertain" as const,
                }
              : notGranted.length > 0
                ? {
                    message: notGranted.join(", "),
                    title: "Not granted",
                    tone: "warning" as const,
                  }
                : undefined;
  const pairingCanBeCancelled =
    controller.state.pairing.milestone === "pairing" ||
    controller.state.pairing.milestone === "awaiting-proposal";

  return (
    <>
      <WrenReviewOverlay
        cancelLabel="Decline"
        confirmDisabled={!canApprove}
        confirmLabel="Connect"
        consequence="Shares this account with the listed networks and methods. Every signature and transaction is still reviewed."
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
        title={`Connect to ${proposalPresentation?.label ?? "this app"}?`}
        visible={activeSurface === "connections" && proposal !== undefined}
      >
        {proposal ? (
          <View style={styles.reviewFlow}>
            {proposalPresentation?.url ? (
              <Text selectable style={styles.origin}>
                {proposalPresentation.url}
              </Text>
            ) : null}
            <WrenLedgerSection title="Access">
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
              <WrenFactRow
                label="Networks"
                value={presentChains(proposal.grantable?.chains ?? [])}
              />
              <WrenFactRow
                label="Methods"
                value={presentWalletConnectMethods(grantedMethods)}
                valueRole="technical"
              />
              <WrenFactRow
                label="Expires"
                value={formatWalletConnectSessionExpiry(proposal.expiresAt)}
              />
              <WrenFactRow
                label="Requester check"
                value={
                  proposal.flaggedAsScam
                    ? "Flagged"
                    : proposal.verification === "INVALID"
                      ? "Domain mismatch"
                      : proposal.verification === "VALID"
                        ? "Domain verified"
                        : "Not verified"
                }
              />
            </WrenLedgerSection>
            {proposalNotice ? (
              <WrenNotice
                message={proposalNotice.message}
                title={proposalNotice.title}
                tone={proposalNotice.tone}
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
        dismissDisabled={controller.busy && !pairingCanBeCancelled}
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
            disconnectStatus={disconnectStatus}
            disconnectStatusTarget={disconnectStatusTarget}
            onConnect={() => {
              onSetPairingMode("scanner");
              onSetSurface("walletconnect");
            }}
            onDisconnectAll={onDisconnectAll}
            onDisconnectSession={onDisconnectSession}
            signingAccountPresent={signingAccountPresent}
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
            signingAccountPresent={signingAccountPresent}
          />
        ) : null}
      </WrenSheet>
    </>
  );
}

function ConnectedSessions({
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
  onDisconnectAll: (launcher: HomeWalletConnectLauncherRef) => void;
  onDisconnectSession: (
    id: string,
    name: string,
    origin: string,
    launcher: HomeWalletConnectLauncherRef,
  ) => void;
  signingAccountPresent: boolean;
}>) {
  const disconnectAllLauncher = useRef<ComponentRef<typeof Pressable>>(null);
  if (controller.state.status === "starting") {
    return (
      <WrenStateView
        compact
        kind="loading"
        message="Starting WalletConnect…"
        title="Starting…"
      />
    );
  }
  if (controller.state.status === "disabled") {
    return (
      <WrenStateView
        compact
        kind="empty"
        message="WalletConnect is not configured in this build."
        title="Not configured"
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
          <WrenStateView
            compact
            actionLabel="Connect an app"
            kind="empty"
            message="Scan a WalletConnect QR code or paste its URI."
            onAction={onConnect}
            title="No connected apps"
          />
        ) : (
          <WrenStateView
            compact
            kind="empty"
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
  signingAccountPresent,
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
  signingAccountPresent: boolean;
}>) {
  const largeText = useWrenLargeTextLayout();
  if (controller.state.status === "starting") {
    return (
      <WrenStateView
        compact
        kind="loading"
        message="Starting WalletConnect…"
        title="Starting…"
      />
    );
  }
  if (controller.state.status === "disabled") {
    return (
      <WrenStateView
        compact
        kind="empty"
        message="WalletConnect is not configured in this build."
        title="Not configured"
      />
    );
  }
  if (controller.state.status === "error") {
    return (
      <WrenStateView
        compact
        actionLabel="Try again"
        kind="error"
        message="Could not start WalletConnect. Try again."
        onAction={controller.retryStart}
        title="WalletConnect unavailable"
      />
    );
  }
  if (!activeAccountPresent) {
    return (
      <WrenStateView
        compact
        kind="empty"
        message="Add an account before connecting."
        title="No account"
      />
    );
  }
  if (!signingAccountPresent) {
    return (
      <WrenStateView
        compact
        kind="empty"
        message="Select a signing account to connect an app."
        title="Signing account required"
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
          label="Paste a link instead"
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
            controller.state.message ?? "Keep Wren open while the app connects."
          }
          tone={recoverable ? "warning" : "pending"}
          title={recoverable ? "No request received" : "Waiting for request"}
        />
        {recoverable ? (
          <View
            style={[
              styles.pairingRecoveryActions,
              largeText && styles.pairingRecoveryActionsLargeText,
            ]}
          >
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
          </View>
        ) : null}
      </View>
    );
  }
  return (
    <View style={styles.pairingFlow}>
      <WrenInput
        editable={!controller.busy}
        label="WalletConnect link"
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
    <WrenLedgerSection
      footer={
        <WrenButton
          ref={disconnectLauncher}
          accessibilityLabel={`Disconnect ${requester.label}`}
          disabled={disconnectBusy}
          label="Disconnect"
          onPress={() => onDisconnect(disconnectLauncher)}
          variant="secondary"
        />
      }
      title={requester.label}
    >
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
          value="Not provided"
        />
      )}
      <WrenFactRow label="Expires" value={permissions.expires} />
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
  origin: { ...wrenTextStyles.mono, color: wrenColors.textMuted },
  error: { ...wrenTextStyles.small, color: wrenColors.danger },
});
