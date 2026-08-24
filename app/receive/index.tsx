import * as Clipboard from "expo-clipboard";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useSQLiteContext } from "expo-sqlite";
import { useEffect, useMemo, useRef, useState, type ComponentRef } from "react";
import {
  AccessibilityInfo,
  Share,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";

import { accountDisplayLabels } from "../../src/application/accountLabels";
import { useAccountProfiles } from "../../src/application/useAccountProfiles";
import { useAccountRegistry } from "../../src/application/useAccountRegistry";
import { useChainRegistry } from "../../src/application/useChainRegistry";
import { WrenActionShelf } from "../../src/components/WrenActionShelf";
import { WrenButton } from "../../src/components/WrenButton";
import { WrenHeaderAction } from "../../src/components/WrenHeaderAction";
import { WrenInput } from "../../src/components/WrenInput";
import { WrenNotice } from "../../src/components/WrenNotice";
import { WrenQrCode } from "../../src/components/WrenQrCode";
import { WrenScreen } from "../../src/components/WrenScreen";
import {
  WrenSelectionGroup,
  WrenSelectionOption,
} from "../../src/components/WrenSelection";
import { WrenSheet } from "../../src/components/WrenSheet";
import { WrenStateView } from "../../src/components/WrenStateView";
import {
  WrenFilmFrame,
  WrenSunkenWell,
} from "../../src/components/WrenSurface";
import { useSingleAction } from "../../src/components/useSingleAction";
import {
  wrenColors,
  wrenFonts,
  wrenSpace,
  wrenTextStyles,
} from "../../src/design/wren";
import { networkPresentationName } from "../../src/design/networkPresentation";
import {
  createReceiveAddressUri,
  createReceivePaymentUri,
  parseNativeReceiveAmount,
} from "../../src/domain/receiveEip681";

type AmountState = Readonly<{
  amount: bigint | undefined;
  error?: string;
}>;

export default function ReceiveScreen() {
  const database = useSQLiteContext();
  const router = useRouter();
  const { chainId: requestedChainId } = useLocalSearchParams<{
    chainId?: string | string[];
  }>();
  const { width } = useWindowDimensions();
  const accounts = useAccountRegistry(database);
  const profiles = useAccountProfiles(database);
  const chains = useChainRegistry(database);
  const systemAction = useSingleAction();
  const [amount, setAmount] = useState("");
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState<string>();
  const [shareError, setShareError] = useState<string>();
  const requestedChain =
    typeof requestedChainId === "string" ? requestedChainId : undefined;
  const [receiveNetwork, setReceiveNetwork] = useState<string>(
    () => requestedChain ?? "all",
  );
  const [networkSheetOpen, setNetworkSheetOpen] = useState(false);
  const networkLauncher = useRef<ComponentRef<typeof WrenHeaderAction>>(null);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );

  useEffect(
    () => () => {
      if (copyTimer.current) clearTimeout(copyTimer.current);
    },
    [],
  );

  const account =
    accounts.phase === "ready"
      ? (accounts.snapshot.selected ?? undefined)
      : undefined;
  const labels = useMemo(
    () =>
      account && accounts.phase === "ready"
        ? accountDisplayLabels(accounts.snapshot.accounts, profiles)
        : {},
    [account, accounts, profiles],
  );
  const malformedRequestedChain =
    requestedChainId !== undefined && typeof requestedChainId !== "string";
  const allNetworks = receiveNetwork === "all";
  const enabledChains =
    chains.phase === "ready"
      ? chains.snapshot.chains.filter((candidate) => candidate.enabled)
      : [];
  const chain =
    chains.phase !== "ready" || allNetworks
      ? undefined
      : chains.snapshot.chains.find(
          (candidate) => candidate.enabled && candidate.id === receiveNetwork,
        );
  const networkName = allNetworks
    ? "All enabled networks"
    : chain
      ? networkPresentationName(chain.id, chain.name)
      : "Network";
  const networkActionLabel = allNetworks ? "All networks" : networkName;
  const amountState = useMemo<AmountState>(() => {
    if (!chain) return Object.freeze({ amount: undefined });
    try {
      return Object.freeze({
        amount: parseNativeReceiveAmount(amount, chain.nativeCurrency.decimals),
      });
    } catch {
      return Object.freeze({
        amount: undefined,
        error: "Enter a valid native amount or leave it blank.",
      });
    }
  }, [amount, chain]);
  const paymentUri = useMemo(() => {
    if (!account) return undefined;
    try {
      if (allNetworks) return createReceiveAddressUri(account.address);
      if (!chain) return undefined;
      return createReceivePaymentUri(
        account.address,
        chain.id,
        amountState.error ? undefined : amountState.amount,
      );
    } catch {
      return undefined;
    }
  }, [account, allNetworks, amountState.amount, amountState.error, chain]);
  const canSharePaymentRequest = Boolean(paymentUri && !amountState.error);
  const qrFrameSize = Math.max(120, Math.min(144, width - wrenSpace[12]));
  const qrIsAddressOnly = allNetworks || amountState.amount === undefined;
  const qrLabel =
    account && (allNetworks || chain)
      ? allNetworks
        ? `Chain-neutral address QR for ${account.address} across enabled EVM networks`
        : `${qrIsAddressOnly ? "Address-only QR" : "Payment request"} for ${account.address} on ${networkName}${
            qrIsAddressOnly
              ? ""
              : ` requesting ${amount.trim()} ${chain?.nativeCurrency.symbol}`
          }`
      : "Payment request";

  const copyAddress = () => {
    if (!account) return;
    systemAction.run(async () => {
      setCopyError(undefined);
      try {
        await Clipboard.setStringAsync(account.address);
        setCopied(true);
        AccessibilityInfo.announceForAccessibility("Address copied");
        if (copyTimer.current) clearTimeout(copyTimer.current);
        copyTimer.current = setTimeout(() => setCopied(false), 1_800);
      } catch {
        setCopyError(
          "Wren could not copy the address. Select the address below and copy it manually.",
        );
        AccessibilityInfo.announceForAccessibility(
          "Address could not be copied",
        );
      }
    });
  };

  const sharePaymentRequest = () => {
    if (!paymentUri || amountState.error) return;
    systemAction.run(async () => {
      setShareError(undefined);
      try {
        await Share.share({
          message: paymentUri,
          title: allNetworks ? "Wren address" : "Wren payment request",
        });
      } catch {
        setShareError(
          allNetworks
            ? "The address could not be shared. You can still copy it."
            : "The payment request could not be shared. You can still copy the full address.",
        );
      }
    });
  };

  const loading = accounts.phase === "loading" || chains.phase === "loading";
  const requestedNetworkUnavailable =
    chains.phase === "ready" &&
    (malformedRequestedChain || (!allNetworks && !chain));
  const chooseNetwork = (network: string) => {
    setReceiveNetwork(network);
    setAmount("");
    setNetworkSheetOpen(false);
  };
  const goBack = () => {
    if (router.canGoBack()) router.back();
    else router.replace("/");
  };

  return (
    <>
      <WrenScreen
        actionShelf={
          account && (allNetworks || chain) ? (
            <WrenActionShelf>
              <WrenButton
                accessibilityLabel={
                  allNetworks ? "Share address" : "Share payment request"
                }
                accessibilityHint={
                  canSharePaymentRequest
                    ? allNetworks
                      ? "Shares the chain-neutral address shown in the QR code"
                      : "Shares the exact payment request shown in the QR code"
                    : "Enter a valid amount or remove it before sharing the payment request"
                }
                disabled={!canSharePaymentRequest}
                label={allNetworks ? "Share address" : "Share request"}
                onPress={sharePaymentRequest}
                style={styles.shelfAction}
                variant="secondary"
              />
              <WrenButton
                accessibilityHint="Copies the complete account address"
                label={copied ? "Address copied" : "Copy address"}
                onPress={copyAddress}
                feedback="impact"
                style={styles.shelfAction}
              />
            </WrenActionShelf>
          ) : undefined
        }
        contentStyle={styles.content}
        headerAction={
          account && (allNetworks || chain) ? (
            <WrenHeaderAction
              accessibilityLabel={`Receive network, ${networkName}`}
              label={networkActionLabel}
              onPress={() => setNetworkSheetOpen(true)}
              ref={networkLauncher}
            />
          ) : undefined
        }
        onBack={goBack}
        title="Receive"
      >
        {loading ? (
          <WrenStateView
            kind="loading"
            message="Loading the selected account and network."
            title="Preparing receive details"
          />
        ) : accounts.phase === "error" ? (
          <WrenStateView
            actionLabel="Go back"
            kind="error"
            message="Wren could not read the saved account. No receive address is shown."
            onAction={goBack}
            title="Accounts unavailable"
          />
        ) : chains.phase === "error" ? (
          <WrenStateView
            actionLabel="Try again"
            kind="error"
            message="Wren could not read the saved networks."
            onAction={chains.refresh}
            title="Networks unavailable"
          />
        ) : !account ? (
          <WrenStateView
            actionLabel="Manage accounts"
            kind="empty"
            message="Add or select an account before receiving assets."
            onAction={() => router.replace("/accounts")}
            title="No account selected"
          />
        ) : requestedNetworkUnavailable ? (
          <WrenStateView
            actionLabel="Go back"
            kind="error"
            message="The requested network is not enabled. Wren did not use a different network."
            onAction={goBack}
            title="Network unavailable"
          />
        ) : allNetworks || chain ? (
          <>
            <WrenFilmFrame seed={19}>
              <WrenSunkenWell style={styles.requestWell}>
                <View style={styles.destination}>
                  <Text style={styles.accountName}>
                    {labels[account.id] ??
                      (account.type === "watch"
                        ? "Watch account"
                        : "Local wallet")}
                  </Text>
                </View>

                {paymentUri ? (
                  <View style={styles.qr}>
                    <View
                      style={[
                        styles.qrFrame,
                        { height: qrFrameSize, width: qrFrameSize },
                      ]}
                    >
                      <WrenQrCode
                        label={qrLabel}
                        maxSize={qrFrameSize}
                        value={paymentUri}
                      />
                    </View>
                    {amountState.error ? (
                      <Text style={styles.addressOnlyCue}>Address only</Text>
                    ) : null}
                  </View>
                ) : null}

                <View style={styles.addressBlock}>
                  <Text
                    accessibilityLabel={`Full address ${account.address}`}
                    adjustsFontSizeToFit
                    minimumFontScale={0.72}
                    numberOfLines={1}
                    selectable
                    style={styles.address}
                  >
                    {account.address}
                  </Text>
                </View>
              </WrenSunkenWell>
            </WrenFilmFrame>

            {copyError ? (
              <WrenNotice
                message={copyError}
                title="Copy unavailable"
                tone="danger"
              />
            ) : null}

            {shareError ? (
              <WrenNotice
                message={shareError}
                title={
                  allNetworks ? "Address not shared" : "Request not shared"
                }
                tone="danger"
              />
            ) : null}

            {chain ? (
              <View style={styles.amountBlock}>
                <WrenInput
                  accessibilityHint="Optional. Leave blank to share only your address."
                  autoCapitalize="none"
                  autoCorrect={false}
                  {...(amountState.error ? { error: amountState.error } : {})}
                  keyboardType="decimal-pad"
                  label={`Amount in ${chain.nativeCurrency.symbol} (optional)`}
                  onChangeText={setAmount}
                  placeholder="0.00"
                  value={amount}
                  valueRole="technical"
                />
              </View>
            ) : null}

            <Text style={styles.networkNote}>
              {allNetworks
                ? "This EVM address is shared across enabled networks. Choose one network to request an amount."
                : `This request is for ${networkName}. Confirm the sender uses the same network.`}
            </Text>
          </>
        ) : null}
      </WrenScreen>
      <WrenSheet
        onClose={() => setNetworkSheetOpen(false)}
        restoreFocusRef={networkLauncher}
        title="Receive network"
        visible={networkSheetOpen}
      >
        <Text style={styles.networkChoiceCopy}>
          All networks shares only your address. Choose one network for an exact
          payment request and optional native amount.
        </Text>
        <WrenSunkenWell style={styles.networkWell}>
          <WrenSelectionGroup style={styles.networkOptions}>
            <WrenSelectionOption
              accessibilityHint="Shares a chain-neutral address request"
              label="All enabled networks"
              onPress={() => chooseNetwork("all")}
              selected={allNetworks}
            />
            {enabledChains.map((candidate) => {
              const label = networkPresentationName(
                candidate.id,
                candidate.name,
              );
              return (
                <WrenSelectionOption
                  accessibilityHint={`Creates a request bound to ${label}`}
                  key={candidate.id}
                  label={label}
                  onPress={() => chooseNetwork(candidate.id)}
                  selected={candidate.id === chain?.id}
                />
              );
            })}
          </WrenSelectionGroup>
        </WrenSunkenWell>
      </WrenSheet>
    </>
  );
}

const styles = StyleSheet.create({
  content: { gap: wrenSpace[4] },
  requestWell: {
    alignItems: "stretch",
    gap: wrenSpace[3],
    padding: wrenSpace[3],
  },
  destination: { alignItems: "center" },
  accountName: {
    ...wrenTextStyles.body,
    color: wrenColors.textPrimary,
    fontFamily: wrenFonts.uiMedium,
  },
  qr: {
    alignItems: "center",
    gap: wrenSpace[1],
  },
  qrFrame: {
    alignItems: "center",
    justifyContent: "center",
  },
  addressOnlyCue: {
    color: wrenColors.textMuted,
    fontFamily: wrenFonts.uiMedium,
    fontSize: 12,
    lineHeight: 16,
  },
  addressBlock: { alignItems: "center" },
  address: {
    alignSelf: "stretch",
    color: wrenColors.textPrimary,
    flexShrink: 1,
    fontFamily: wrenFonts.monoRegular,
    fontSize: 13,
    lineHeight: 20,
    minWidth: 0,
    textAlign: "center",
  },
  amountBlock: { gap: wrenSpace[3] },
  networkChoiceCopy: {
    ...wrenTextStyles.small,
    color: wrenColors.textMuted,
  },
  networkNote: {
    color: wrenColors.textMuted,
    fontFamily: wrenFonts.uiRegular,
    fontSize: 12,
    lineHeight: 17,
    textAlign: "center",
  },
  networkOptions: { gap: wrenSpace[1] },
  networkWell: { padding: wrenSpace[1] },
  shelfAction: { flex: 1 },
});
