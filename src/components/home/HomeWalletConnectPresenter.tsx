import { StyleSheet, Text, View } from "react-native";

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
import { WalletConnectQrScanner } from "../walletConnect/WalletConnectQrScanner";
import {
  ConnectedSessions,
  type useWalletConnectDisconnect,
  WalletConnectDisconnectReview,
} from "../walletConnect/ConnectedSessions";
import {
  presentWalletConnectMethods,
  ungrantedWalletConnectValues,
} from "../walletConnect/proposalPresentation";
import {
  formatWalletConnectSessionExpiry,
  presentWalletConnectProposal,
} from "../walletConnect/sessionPresentation";

export type HomeWalletConnectSurface = "connections" | "walletconnect" | null;
export type HomeWalletConnectPairingMode = "paste" | "scanner" | "waiting";

type Controller = ReturnType<typeof useWalletConnect>;

export function HomeWalletConnectPresenter({
  activeAccountPresent,
  activeSurface,
  canPair,
  configuredChains,
  controller,
  currentTimeSeconds,
  disconnect,
  proposalAuthority,
  onApproveProposal,
  onClose,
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
  disconnect: ReturnType<typeof useWalletConnectDisconnect>;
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
  const chainMethods = proposal?.grantable?.chainMethods ?? [];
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
    ...chainMethods.flatMap(({ chainId, omittedMethods }) =>
      omittedMethods.length > 0
        ? [
            `${presentWalletConnectMethods(omittedMethods)} on ${presentChains([chainId])}`,
          ]
        : [],
    ),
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
                  message: `Check the full website address before connecting.${notGrantedText}`,
                  title: "Website not verified",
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
        consequence="Shares your address on the networks below. You’ll still review and approve every signature and transaction."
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
              {chainMethods.length === 0 ? (
                <WrenFactRow label="Networks" value="None" />
              ) : (
                chainMethods.map(({ chainId, methods }) => (
                  <WrenFactRow
                    key={chainId}
                    label={presentChains([chainId])}
                    value={presentWalletConnectMethods(methods)}
                    valueRole="technical"
                  />
                ))
              )}
              <WrenFactRow
                label="Expires"
                value={formatWalletConnectSessionExpiry(proposal.expiresAt)}
              />
              <WrenFactRow
                label="Domain check"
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
            {...disconnect.sessionProps}
            configuredChains={configuredChains}
            controller={controller}
            onConnect={() => {
              onSetPairingMode("scanner");
              onSetSurface("walletconnect");
            }}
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
      <WalletConnectDisconnectReview {...disconnect.reviewProps} />
    </>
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
              label="Paste link"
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

const styles = StyleSheet.create({
  reviewFlow: { gap: wrenSpace[4] },
  pairingFlow: { gap: wrenSpace[3] },
  pairingRecoveryActions: { flexDirection: "row", gap: wrenSpace[2] },
  pairingRecoveryActionsLargeText: { flexDirection: "column" },
  pairingRecoveryAction: { flex: 1 },
  origin: { ...wrenTextStyles.mono, color: wrenColors.textMuted },
  error: { ...wrenTextStyles.small, color: wrenColors.danger },
});
