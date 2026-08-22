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
  const [amountOpen, setAmountOpen] = useState(false);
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
    if (!account || !chain || amountState.error) return undefined;
    try {
      return createReceivePaymentUri(
        account.address,
        chain.id,
        amountState.amount,
      );
    } catch {
      return undefined;
    }
  }, [account, amountState.amount, amountState.error, chain]);
  const qrLabel =
    account && chain
      ? `Payment request for ${account.address} on ${networkName}${
          amountState.amount === undefined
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
    if (!paymentUri) return;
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
                paymentUri
                  ? "Shares the exact payment request shown in the QR code"
                  : "Enter a valid amount or remove it before sharing the payment request"
              }
              disabled={!paymentUri}
              label="Share request"
              onPress={sharePaymentRequest}
              style={styles.shelfAction}
              variant="secondary"
            />
            <WrenButton
              accessibilityHint="Copies the complete account address"
              label={copied ? "Address copied" : "Copy address"}
              onPress={copyAddress}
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
          message="Reading the selected account and network."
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
          title="No primary account"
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
          <View style={styles.destination}>
            <Text style={styles.accountName}>
              {labels[account.id] ??
                (account.type === "watch" ? "Watch account" : "Local wallet")}
            </Text>
            <Text style={styles.network}>on {networkName}</Text>
          </View>

          {paymentUri ? (
            <View style={styles.qr}>
              <WrenQrCode
                label={qrLabel}
                maxSize={Math.max(128, Math.min(192, width - wrenSpace[12]))}
                value={paymentUri}
              />
            </View>
          ) : null}

          <View style={styles.addressBlock}>
            <Text style={styles.addressLabel}>Address</Text>
            <Text
              accessibilityLabel={`Full address ${account.address}`}
              selectable
              style={styles.address}
            >
              {account.address}
            </Text>
          </View>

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

          {amountOpen ? (
            <View style={styles.amountBlock}>
              <WrenInput
                accessibilityHint="The sender can change or remove this requested amount"
                autoCapitalize="none"
                autoCorrect={false}
                {...(amountState.error ? { error: amountState.error } : {})}
                keyboardType="decimal-pad"
                label={`Requested amount (${chain.nativeCurrency.symbol})`}
                onChangeText={setAmount}
                placeholder="0.00"
                supportingText="The sender can change or remove this amount."
                value={amount}
                valueRole="technical"
              />
              <WrenButton
                label="Remove requested amount"
                onPress={() => {
                  setAmount("");
                  setAmountOpen(false);
                }}
                variant="secondary"
              />
            </View>
          ) : (
            <WrenButton
              label="Request an amount"
              onPress={() => setAmountOpen(true)}
              variant="secondary"
            />
          )}

          <WrenNotice
            message={`Use this address only on ${networkName}. Confirm the asset is supported before sending. Wren does not verify who controls a copied address.`}
            title="Check the network"
            tone="warning"
          />
          {!paymentUri ? (
            <WrenNotice
              message="You can still copy the full address."
              title="QR code unavailable"
              tone="uncertain"
            />
          ) : null}
        </>
      ) : null}
    </WrenScreen>
  );
}

const styles = StyleSheet.create({
  content: { gap: wrenSpace[4] },
  destination: { alignItems: "center", gap: wrenSpace[1] },
  accountName: {
    color: wrenColors.textPrimary,
    fontFamily: wrenFonts.uiMedium,
    fontSize: 20,
    lineHeight: 26,
  },
  network: {
    color: wrenColors.textTertiary,
    fontFamily: wrenFonts.uiRegular,
    fontSize: 13,
    lineHeight: 18,
  },
  qr: {
    alignItems: "center",
  },
  addressBlock: {
    alignItems: "center",
    gap: wrenSpace[2],
  },
  addressLabel: {
    color: wrenColors.textMuted,
    fontFamily: wrenFonts.uiMedium,
    fontSize: 12,
    letterSpacing: 0.2,
    lineHeight: 16,
    textTransform: "uppercase",
  },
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
  shelfAction: { flex: 1 },
});
