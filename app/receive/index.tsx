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
import {
  WrenFactRow,
  WrenLedgerSection,
} from "../../src/components/WrenLedger";
import { WrenNotice } from "../../src/components/WrenNotice";
import { WrenQrCode } from "../../src/components/WrenQrCode";
import { WrenScreen } from "../../src/components/WrenScreen";
import { WrenStateView } from "../../src/components/WrenStateView";
import { useSingleAction } from "../../src/components/useSingleAction";
import { wrenColors, wrenSpace } from "../../src/design/wren";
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
  const requestedChain =
    typeof requestedChainId === "string" ? requestedChainId : undefined;
  const chain =
    chains.phase !== "ready"
      ? undefined
      : requestedChain
        ? chains.snapshot.chains.find(
            (candidate) => candidate.enabled && candidate.id === requestedChain,
          )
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

  const copyAddress = () => {
    if (!account) return;
    systemAction.run(async () => {
      try {
        await Clipboard.setStringAsync(account.address);
        setCopied(true);
        AccessibilityInfo.announceForAccessibility("Address copied");
        if (copyTimer.current) clearTimeout(copyTimer.current);
        copyTimer.current = setTimeout(() => setCopied(false), 1_800);
      } catch {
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
          "The payment request could not be shared. You can still copy the raw address.",
        );
      }
    });
  };

  const loading = accounts.phase === "loading" || chains.phase === "loading";
  const requestedNetworkUnavailable =
    chains.phase === "ready" && requestedChain !== undefined && !chain;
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
              accessibilityHint={
                paymentUri
                  ? "Shares the exact payment request shown in the QR code"
                  : "Enter a valid requested amount before sharing the payment request"
              }
              disabled={!paymentUri}
              label="Share payment request"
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
      onBack={goBack}
      subtitle="Show the exact account and network before sharing."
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
          message="The saved account registry could not be read. No receive address is shown."
          onAction={goBack}
          title="Accounts unavailable"
        />
      ) : chains.phase === "error" ? (
        <WrenStateView
          actionLabel="Try again"
          kind="error"
          message="The saved network registry could not be read."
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
          message="The requested network is not enabled. Wren did not substitute a different network."
          onAction={goBack}
          title="Network unavailable"
        />
      ) : chain ? (
        <>
          <View style={styles.identity}>
            <Text style={styles.eyebrow}>RECEIVING TO</Text>
            <Text style={styles.accountName}>
              {labels[account.id] ??
                (account.type === "watch" ? "Watch account" : "Local wallet")}
            </Text>
            <Text style={styles.network}>{networkName}</Text>
          </View>

          {paymentUri ? (
            <View style={styles.qrFrame}>
              <WrenQrCode
                label={`Receive QR code for ${account.address} on ${networkName}`}
                size={Math.max(128, Math.min(224, width - wrenSpace[12]))}
                value={paymentUri}
              />
            </View>
          ) : null}

          <WrenLedgerSection title="Receive details">
            <WrenFactRow
              label="Account"
              value={
                labels[account.id] ??
                (account.type === "watch" ? "Watch account" : "Local wallet")
              }
            />
            <WrenFactRow label="Network" value={networkName} />
            <WrenFactRow
              label="Full address"
              value={account.address}
              valueRole="technical"
            />
          </WrenLedgerSection>

          {shareError ? (
            <WrenNotice
              message={shareError}
              title="Payment-request sharing unavailable"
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
            message={`Only send ${chain.nativeCurrency.symbol} on ${networkName} to this address. Wren does not verify who controls a copied address.`}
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
  identity: { gap: wrenSpace[1] },
  eyebrow: {
    color: wrenColors.gold,
    fontSize: 12,
    letterSpacing: 0.8,
    lineHeight: 16,
  },
  accountName: { color: wrenColors.textPrimary, fontSize: 20, lineHeight: 26 },
  network: { color: wrenColors.textTertiary, fontSize: 13, lineHeight: 18 },
  qrFrame: {
    alignItems: "center",
    backgroundColor: "#F2F4EF",
    padding: wrenSpace[4],
  },
  amountBlock: { gap: wrenSpace[3] },
  shelfAction: { flex: 1 },
});
