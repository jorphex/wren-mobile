import * as Clipboard from "expo-clipboard";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useSQLiteContext } from "expo-sqlite";
import { useEffect, useMemo, useRef, useState } from "react";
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
import { WrenInput } from "../../src/components/WrenInput";
import { WrenNotice } from "../../src/components/WrenNotice";
import { WrenQrCode } from "../../src/components/WrenQrCode";
import { WrenScreen } from "../../src/components/WrenScreen";
import { WrenStateView } from "../../src/components/WrenStateView";
import {
  WrenFilmFrame,
  WrenSunkenWell,
} from "../../src/components/WrenSurface";
import { useSingleAction } from "../../src/components/useSingleAction";
import { wrenColors, wrenFonts, wrenSpace } from "../../src/design/wren";
import { networkPresentationName } from "../../src/design/networkPresentation";
import {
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
  const hasRequestedChain = requestedChainId !== undefined;
  const requestedChain =
    typeof requestedChainId === "string" ? requestedChainId : undefined;
  const chain =
    chains.phase !== "ready"
      ? undefined
      : hasRequestedChain
        ? requestedChain
          ? chains.snapshot.chains.find(
              (candidate) =>
                candidate.enabled && candidate.id === requestedChain,
            )
          : undefined
        : chains.snapshot.selected;
  const networkName = chain
    ? networkPresentationName(chain.id, chain.name)
    : "Network";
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
    if (!account || !chain) return undefined;
    try {
      return createReceivePaymentUri(
        account.address,
        chain.id,
        amountState.error ? undefined : amountState.amount,
      );
    } catch {
      return undefined;
    }
  }, [account, amountState.amount, amountState.error, chain]);
  const canSharePaymentRequest = Boolean(paymentUri && !amountState.error);
  const qrFrameSize = Math.max(120, Math.min(144, width - wrenSpace[12]));
  const qrIsAddressOnly = amountState.amount === undefined;
  const qrLabel =
    account && chain
      ? `${qrIsAddressOnly ? "Address-only QR" : "Payment request"} for ${account.address} on ${networkName}${
          qrIsAddressOnly
            ? ""
            : ` requesting ${amount.trim()} ${chain.nativeCurrency.symbol}`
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
          title: "Wren payment request",
        });
      } catch {
        setShareError(
          "The payment request could not be shared. You can still copy the full address.",
        );
      }
    });
  };

  const loading = accounts.phase === "loading" || chains.phase === "loading";
  const requestedNetworkUnavailable =
    chains.phase === "ready" && hasRequestedChain && !chain;
  const goBack = () => {
    if (router.canGoBack()) router.back();
    else router.replace("/");
  };

  return (
    <WrenScreen
      actionShelf={
        account && chain ? (
          <WrenActionShelf>
            <WrenButton
              accessibilityLabel="Share payment request"
              accessibilityHint={
                canSharePaymentRequest
                  ? "Shares the exact payment request shown in the QR code"
                  : "Enter a valid amount or remove it before sharing the payment request"
              }
              disabled={!canSharePaymentRequest}
              label="Share request"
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
      ) : chain ? (
        <>
          <WrenFilmFrame seed={19}>
            <WrenSunkenWell style={styles.requestWell}>
              <View style={styles.destination}>
                <Text style={styles.accountName}>
                  {labels[account.id] ??
                    (account.type === "watch"
                      ? "Watch account"
                      : "Local wallet")}
                  {" · "}
                  {networkName}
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
              title="Payment request not shared"
              tone="danger"
            />
          ) : null}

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

          <Text style={styles.networkWarning}>
            Only receive assets supported on {networkName}.
          </Text>
        </>
      ) : null}
    </WrenScreen>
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
    color: wrenColors.textPrimary,
    fontFamily: wrenFonts.uiMedium,
    fontSize: 17,
    lineHeight: 22,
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
  networkWarning: {
    color: wrenColors.warning,
    fontFamily: wrenFonts.uiRegular,
    fontSize: 12,
    lineHeight: 17,
    textAlign: "center",
  },
  shelfAction: { flex: 1 },
});
