import * as Clipboard from "expo-clipboard";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useSQLiteContext } from "expo-sqlite";
import { useEffect, useMemo, useRef, useState, type ComponentRef } from "react";
import {
  AccessibilityInfo,
  Pressable,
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
import { wrenCopyFeedback } from "../../src/components/WrenHaptics";
import { WrenIcon } from "../../src/components/WrenIcon";
import { WrenInput } from "../../src/components/WrenInput";
import { WrenListRow } from "../../src/components/WrenListRow";
import { WrenNotice } from "../../src/components/WrenNotice";
import { WrenQrCode } from "../../src/components/WrenQrCode";
import { WrenScreen } from "../../src/components/WrenScreen";
import {
  WrenSelectionGroup,
  WrenSelectionOption,
} from "../../src/components/WrenSelection";
import { WrenSheet } from "../../src/components/WrenSheet";
import { WrenStateView } from "../../src/components/WrenStateView";
import { WrenMark } from "../../src/components/WrenMark";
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
import { compactAddress } from "../../src/design/addressPresentation";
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
  const [copiedAddress, setCopiedAddress] = useState<string>();
  const [copyError, setCopyError] = useState<string>();
  const [shareError, setShareError] = useState<string>();
  const requestedChain =
    typeof requestedChainId === "string" ? requestedChainId : undefined;
  const [receiveNetwork, setReceiveNetwork] = useState<string>(
    () => requestedChain ?? "all",
  );
  const [receiveAccountId, setReceiveAccountId] = useState<string>();
  const [accountSheetOpen, setAccountSheetOpen] = useState(false);
  const [networkSheetOpen, setNetworkSheetOpen] = useState(false);
  const accountLauncher = useRef<ComponentRef<typeof Pressable>>(null);
  const networkLauncher = useRef<ComponentRef<typeof WrenHeaderAction>>(null);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const copyGeneration = useRef(0);
  const shareGeneration = useRef(0);

  useEffect(
    () => () => {
      copyGeneration.current += 1;
      shareGeneration.current += 1;
      if (copyTimer.current) clearTimeout(copyTimer.current);
    },
    [],
  );

  const availableAccounts =
    accounts.phase === "ready" ? accounts.snapshot.accounts : [];
  const account =
    accounts.phase === "ready"
      ? (availableAccounts.find(
          (candidate) => candidate.id === receiveAccountId,
        ) ??
        accounts.snapshot.selected ??
        undefined)
      : undefined;
  const labels = useMemo(
    () =>
      accounts.phase === "ready"
        ? accountDisplayLabels(accounts.snapshot.accounts, profiles)
        : {},
    [accounts, profiles],
  );
  const accountLabel = account
    ? (labels[account.id] ??
      (account.type === "watch" ? "Watch account" : "Local wallet"))
    : "Account";
  const canChooseAccount = availableAccounts.length > 1;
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
  const qrFrameSize = Math.max(120, Math.min(176, width - wrenSpace[12]));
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
    const generation = ++copyGeneration.current;
    const address = account.address;
    systemAction.run(async () => {
      setCopyError(undefined);
      try {
        if (!(await Clipboard.setStringAsync(address)))
          throw new Error("clipboard-write-failed");
        if (generation !== copyGeneration.current) return;
        wrenCopyFeedback();
        setCopiedAddress(address);
        AccessibilityInfo.announceForAccessibility("Address copied");
        if (copyTimer.current) clearTimeout(copyTimer.current);
        copyTimer.current = setTimeout(() => {
          copyTimer.current = undefined;
          setCopiedAddress(undefined);
        }, 1_800);
      } catch {
        if (generation !== copyGeneration.current) return;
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
    const generation = ++shareGeneration.current;
    systemAction.run(async () => {
      setShareError(undefined);
      try {
        await Share.share({
          message: paymentUri,
          title: allNetworks ? "Wren address" : "Wren payment request",
        });
      } catch {
        if (generation !== shareGeneration.current) return;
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
    shareGeneration.current += 1;
    setReceiveNetwork(network);
    setAmount("");
    setNetworkSheetOpen(false);
  };
  const chooseAccount = (accountId: string) => {
    copyGeneration.current += 1;
    shareGeneration.current += 1;
    if (copyTimer.current) {
      clearTimeout(copyTimer.current);
      copyTimer.current = undefined;
    }
    setCopiedAddress(undefined);
    setCopyError(undefined);
    setShareError(undefined);
    setReceiveAccountId(accountId);
    setAccountSheetOpen(false);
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
                fillHeight
                label={allNetworks ? "Share address" : "Share request"}
                onPress={sharePaymentRequest}
                style={styles.shelfAction}
                variant="secondary"
              />
              <WrenButton
                accessibilityHint="Copies the complete account address"
                fillHeight
                icon={
                  <WrenIcon
                    color={
                      copiedAddress === account.address
                        ? wrenColors.success
                        : wrenColors.textInverse
                    }
                    name={copiedAddress === account.address ? "check" : "copy"}
                    size={18}
                  />
                }
                variant={
                  copiedAddress === account.address ? "success" : "primary"
                }
                label={
                  copiedAddress === account.address
                    ? "Address copied"
                    : "Copy address"
                }
                onPress={copyAddress}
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
                <View style={styles.cardHeading}>
                  <WrenIcon
                    color={wrenColors.textSecondary}
                    name="receive"
                    size={20}
                  />
                  <Text style={styles.cardHeadingLabel}>Ready to receive</Text>
                  <WrenMark size={28} />
                </View>
                <View style={styles.destination}>
                  {canChooseAccount ? (
                    <Pressable
                      ref={accountLauncher}
                      accessibilityHint="Choose which account this Receive screen shows"
                      accessibilityLabel={`${accountLabel}, ${account.type === "watch" ? "Watch-only, " : ""}${account.address}`}
                      accessibilityRole="button"
                      onPress={() => setAccountSheetOpen(true)}
                      style={({ pressed }) => [
                        styles.accountChoice,
                        pressed && styles.accountChoicePressed,
                      ]}
                    >
                      <Text numberOfLines={1} style={styles.accountName}>
                        {accountLabel}
                      </Text>
                      <WrenIcon
                        color={wrenColors.textMuted}
                        name="chevron-down"
                        size={14}
                      />
                    </Pressable>
                  ) : (
                    <Text numberOfLines={1} style={styles.accountNameStatic}>
                      {accountLabel}
                    </Text>
                  )}
                  {account.type === "watch" ? (
                    <Text style={styles.accountCapability}>Watch-only</Text>
                  ) : null}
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
                  <Text style={styles.addressLabel}>Wallet address</Text>
                  <Text
                    accessibilityLabel={`Full address ${account.address}`}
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
                ? "Choose a network to request an amount."
                : `${networkName} request · sender must use the same network.`}
            </Text>
          </>
        ) : null}
      </WrenScreen>
      <WrenSheet
        onClose={() => setAccountSheetOpen(false)}
        restoreFocusRef={accountLauncher}
        title="Receive account"
        visible={accountSheetOpen}
      >
        <WrenFilmFrame>
          <View accessibilityRole="radiogroup">
            {availableAccounts.map((candidate) => {
              const label =
                labels[candidate.id] ??
                (candidate.type === "watch" ? "Watch account" : "Local wallet");
              return (
                <WrenListRow
                  accessibilityHint="Shows this account on Receive without changing Wallet"
                  accessibilityRole="radio"
                  key={candidate.id}
                  leading={
                    <WrenIcon
                      color={wrenColors.gold}
                      name={candidate.type === "watch" ? "account" : "wallet"}
                      size={18}
                    />
                  }
                  onPress={() => chooseAccount(candidate.id)}
                  selected={candidate.id === account?.id}
                  showChevron={false}
                  subtitle={`${candidate.type === "watch" ? "Watch-only · " : ""}${compactAddress(candidate.address)}`}
                  title={label}
                />
              );
            })}
          </View>
        </WrenFilmFrame>
      </WrenSheet>
      <WrenSheet
        onClose={() => setNetworkSheetOpen(false)}
        restoreFocusRef={networkLauncher}
        title="Receive network"
        visible={networkSheetOpen}
      >
        <Text style={styles.networkChoiceCopy}>
          All networks shares the address only. Choose one network to add an
          optional native amount.
        </Text>
        <WrenSelectionGroup style={styles.networkOptions}>
          <WrenSelectionOption
            accessibilityHint="Shares a chain-neutral address request"
            label="All enabled networks"
            onPress={() => chooseNetwork("all")}
            selected={allNetworks}
          />
          {enabledChains.map((candidate) => {
            const label = networkPresentationName(candidate.id, candidate.name);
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
      </WrenSheet>
    </>
  );
}

const styles = StyleSheet.create({
  content: { gap: wrenSpace[4] },
  requestWell: {
    alignItems: "stretch",
    gap: wrenSpace[4],
    padding: wrenSpace[4],
  },
  cardHeading: {
    alignItems: "center",
    flexDirection: "row",
    gap: wrenSpace[2],
  },
  cardHeadingLabel: {
    ...wrenTextStyles.small,
    color: wrenColors.textSecondary,
    flex: 1,
  },
  addressLabel: {
    ...wrenTextStyles.caption,
    color: wrenColors.textMuted,
    marginBottom: wrenSpace[2],
  },
  destination: { alignItems: "center" },
  accountCapability: { ...wrenTextStyles.caption, color: wrenColors.textMuted },
  accountChoice: {
    alignItems: "center",
    flexDirection: "row",
    gap: wrenSpace[2],
    minHeight: 48,
    paddingHorizontal: wrenSpace[3],
  },
  accountChoicePressed: { opacity: 0.72 },
  accountName: {
    ...wrenTextStyles.heading,
    color: wrenColors.textPrimary,
    fontFamily: wrenFonts.uiHeadingSemibold,
  },
  accountNameStatic: {
    ...wrenTextStyles.heading,
    color: wrenColors.textPrimary,
    fontFamily: wrenFonts.uiHeadingSemibold,
    minHeight: 48,
    paddingVertical: wrenSpace[3],
  },
  qr: {
    alignItems: "center",
    gap: wrenSpace[1],
  },
  qrFrame: {
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#D3D8D0",
    borderRadius: 4,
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
  shelfAction: { flex: 1 },
});
