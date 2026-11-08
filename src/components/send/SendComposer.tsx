import type { BarcodeScanningResult } from "expo-camera";
import { forwardRef, useEffect, useMemo, useRef, useState } from "react";
import {
  AccessibilityInfo,
  findNodeHandle,
  FlatList,
  Keyboard,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";

import { compactContactOutsideWrenStatus } from "../../application/contactProvenancePresentation";
import {
  sendRecipientChoices,
  type SendRecipientChoice,
} from "../../application/sendRecipientChoices";
import type { Account, SecretAccount } from "../../domain/account";
import type { EvmChainConfig } from "../../domain/chain";
import type { Contact } from "../../domain/contact";
import { compactAddress } from "../../design/addressPresentation";
import { networkPresentationName } from "../../design/networkPresentation";
import type { AddressQrChainMatch } from "../../domain/addressQr";
import {
  useWrenLargeTextLayout,
  wrenColors,
  wrenFonts,
  wrenSpace,
  wrenTargets,
  wrenTextStyles,
} from "../../design/wren";
import { AssetMark } from "../assets/AssetMark";
import { MASKED_BALANCE_VALUE } from "../assets/useBalancePrivacyPresentation";
import { WrenButton } from "../WrenButton";
import { WrenCameraScanner } from "../WrenCameraScanner";
import { WrenInput } from "../WrenInput";
import { WrenIcon } from "../WrenIcon";
import { WrenFormSection } from "../WrenLedger";
import { WrenSheet } from "../WrenSheet";
import { WrenFilmFrame } from "../WrenSurface";

export type ManualRecipientProvenance = "manual" | "scanned" | "ens";
export type RecipientStatus =
  "empty" | "typing" | "resolving" | "resolved" | "error";
export type RecipientError = "invalid" | "ens-no-record" | "ens-unavailable";

function contactProvenance(contact: Contact): string | undefined {
  return compactContactOutsideWrenStatus(contact.checkedOutsideWrenAt);
}

export const NativeTransferComposer = forwardRef<
  Text,
  {
    readonly amountsHidden: boolean;
    readonly amountDecimal: string;
    readonly amountExceedsBalance: boolean;
    readonly amountInvalid: boolean;
    readonly balanceText: string;
    readonly balanceUnavailable: boolean;
    readonly canReview: boolean;
    readonly canUseMax: boolean;
    readonly chain: EvmChainConfig;
    readonly contact: Contact | undefined;
    readonly contactPickerOpen: boolean;
    readonly feeControl: React.ReactNode;
    readonly manualAddress: string;
    readonly manualCanonicalAddress: string | undefined;
    readonly manualRecipientProvenance: ManualRecipientProvenance;
    readonly onAmountChange: (value: string) => void;
    readonly onClearRecipient: () => void;
    readonly onChooseAsset: () => void;
    readonly onCopyRecipient: () => void;
    readonly onOpenContacts: () => void;
    readonly onOpenScanner: () => void;
    readonly onRefreshBalance: () => void;
    readonly onReview: () => void;
    readonly onSetManualAddress: (value: string) => void;
    readonly onUseMax: () => void;
    readonly signer: SecretAccount;
    readonly signerLabel?: string;
    readonly recipientValid: boolean;
    readonly recipientError: RecipientError | undefined;
    readonly recipientCopied: boolean;
    readonly recentRecipientSuggestions: React.ReactNode;
    readonly recipientStatus: RecipientStatus;
    readonly scannerOpen: boolean;
    readonly usingMax: boolean;
  }
>(function NativeTransferComposer(props, headingRef) {
  const networkName = networkPresentationName(props.chain.id, props.chain.name);
  const recipientRef = useRef<React.ElementRef<typeof TextInput>>(null);
  const amountRef = useRef<React.ElementRef<typeof TextInput>>(null);
  const recipientActionRef = useRef<React.ElementRef<typeof Pressable>>(null);
  const scannerActionRef = useRef<React.ElementRef<typeof Pressable>>(null);
  const contactPickerWasOpen = useRef(false);
  const scannerWasOpen = useRef(false);
  const [amountTouched, setAmountTouched] = useState(false);
  const [recipientSelection, setRecipientSelection] = useState<
    { start: number; end: number } | undefined
  >(undefined);
  const [recipientTouched, setRecipientTouched] = useState(false);
  const largeText = useWrenLargeTextLayout();
  const recipientFeedback = props.manualCanonicalAddress ? (
    <ResolvedRecipient
      address={props.manualCanonicalAddress}
      copied={props.recipientCopied}
      detail={
        props.manualRecipientProvenance === "ens"
          ? `ENS · ${props.manualAddress.trim()}`
          : props.manualRecipientProvenance === "scanned"
            ? "Scanned"
            : "Recipient address"
      }
      onCopy={props.onCopyRecipient}
    />
  ) : props.recipientStatus === "resolving" ? (
    <Text accessibilityLiveRegion="polite" style={styles.hintInline}>
      Resolving ENS…
    </Text>
  ) : !props.recipientValid &&
    (recipientTouched || props.recipientStatus === "error") ? (
    <Text accessibilityRole="alert" style={styles.warningInline}>
      {props.recipientStatus === "error"
        ? props.recipientError === "ens-unavailable"
          ? "ENS is unavailable. Enter the full address or try again."
          : props.recipientError === "ens-no-record"
            ? "No address found for this ENS name."
            : "Enter a valid, nonzero EVM address or ENS name."
        : props.manualAddress.trim().length > 0
          ? "Enter a valid address or complete ENS name."
          : "Enter an address or choose a saved contact."}
    </Text>
  ) : null;

  useEffect(() => {
    if (props.contactPickerOpen) {
      contactPickerWasOpen.current = true;
      return;
    }
    if (!contactPickerWasOpen.current) return;
    contactPickerWasOpen.current = false;
    const timer = setTimeout(() => {
      const node = findNodeHandle(recipientActionRef.current);
      if (node !== null) AccessibilityInfo.setAccessibilityFocus(node);
    }, 50);
    return () => clearTimeout(timer);
  }, [props.contactPickerOpen]);

  useEffect(() => {
    if (props.scannerOpen) {
      scannerWasOpen.current = true;
      return;
    }
    if (!scannerWasOpen.current) return;
    scannerWasOpen.current = false;
    const timer = setTimeout(() => {
      const node = findNodeHandle(scannerActionRef.current);
      if (node !== null) AccessibilityInfo.setAccessibilityFocus(node);
    }, 50);
    return () => clearTimeout(timer);
  }, [props.scannerOpen]);

  useEffect(() => {
    if (Platform.OS !== "android") return;
    const subscription = Keyboard.addListener("keyboardDidHide", () => {
      recipientRef.current?.blur();
      amountRef.current?.blur();
    });
    return () => subscription.remove();
  }, []);

  return (
    <WrenFilmFrame>
      <Text
        ref={headingRef}
        accessibilityRole="header"
        style={styles.visuallyHidden}
      >
        New transfer
      </Text>
      <WrenFormSection embedded title="Asset">
        <Pressable
          accessibilityHint="Choose another asset or network"
          accessibilityLabel={`Sending with ${props.chain.nativeCurrency.symbol} on ${networkName}`}
          accessibilityRole="button"
          onPress={props.onChooseAsset}
          style={({ pressed }) => [
            styles.authoritySummary,
            pressed && styles.authoritySummaryPressed,
          ]}
        >
          <SendNetworkIdentity
            chainId={props.chain.id}
            name={networkName}
            symbol={props.chain.nativeCurrency.symbol}
            testnet={props.chain.testnet}
          />
          <Text
            accessibilityLabel={`From ${props.signer.address}`}
            numberOfLines={1}
            style={styles.authorityAddress}
          >
            {props.signerLabel ? `${props.signerLabel} · ` : "From "}
            {compactAddress(props.signer.address)}
          </Text>
          <Text style={styles.changeAsset}>Change</Text>
        </Pressable>
      </WrenFormSection>
      <WrenFormSection embedded title="Amount">
        <WrenInput
          ref={amountRef}
          autoCorrect={false}
          inputMode="decimal"
          keyboardType="decimal-pad"
          label={`Amount in ${props.chain.nativeCurrency.symbol}`}
          labelVisible={false}
          onChangeText={props.onAmountChange}
          onBlur={() => setAmountTouched(true)}
          onSubmitEditing={() => {
            setAmountTouched(true);
            if (props.contact) {
              if (props.canReview) props.onReview();
            } else {
              recipientRef.current?.focus();
            }
          }}
          placeholder="0"
          style={styles.amountInput}
          returnKeyType={props.contact ? "done" : "next"}
          valueRole="technical"
          value={props.amountDecimal}
        />
        <View
          style={[
            styles.availableRow,
            largeText && styles.availableRowLargeText,
          ]}
        >
          <Text accessibilityLiveRegion="polite" style={styles.availableText}>
            {props.balanceUnavailable
              ? "Balance unavailable"
              : `Available: ${props.amountsHidden ? `${MASKED_BALANCE_VALUE} · Max requires visible balances` : props.balanceText}`}
          </Text>
          {props.balanceUnavailable ? (
            <WrenButton
              label="Refresh"
              onPress={props.onRefreshBalance}
              style={styles.maxButton}
              variant="secondary"
            />
          ) : (
            <WrenButton
              busy={props.usingMax}
              busyLabel="Calculating Max…"
              disabled={!props.canUseMax}
              label="Max"
              onPress={props.onUseMax}
              style={styles.maxButton}
              variant="secondary"
            />
          )}
        </View>
        {amountTouched && props.amountInvalid ? (
          <Text accessibilityRole="alert" style={styles.warning}>
            Enter a valid amount for this network.
          </Text>
        ) : null}
        {amountTouched && props.amountExceedsBalance ? (
          <Text accessibilityRole="alert" style={styles.warning}>
            Amount is greater than the known balance.
          </Text>
        ) : null}
      </WrenFormSection>
      <WrenFormSection embedded title="Recipient">
        {props.contact ? (
          <>
            <ResolvedRecipient
              address={props.contact.address}
              copied={props.recipientCopied}
              detail={`${props.contact.label} · Saved contact`}
              onCopy={props.onCopyRecipient}
            />
            <Pressable
              ref={recipientActionRef}
              accessibilityRole="button"
              onPress={props.onClearRecipient}
              style={styles.inlineButton}
            >
              <Text style={styles.inlineText}>Choose another recipient</Text>
            </Pressable>
          </>
        ) : (
          <>
            <WrenInput
              ref={recipientRef}
              autoCapitalize="none"
              autoCorrect={false}
              label="Recipient EVM address or ENS name"
              labelVisible={false}
              onChangeText={props.onSetManualAddress}
              onBlur={() => {
                setRecipientTouched(true);
                setRecipientSelection({ start: 0, end: 0 });
              }}
              onFocus={() => setRecipientSelection(undefined)}
              onSubmitEditing={() => {
                setRecipientTouched(true);
                if (props.canReview) props.onReview();
              }}
              placeholder="0x… or name.eth"
              returnKeyType="done"
              selection={recipientSelection}
              spellCheck={false}
              valueRole="technical"
              value={props.manualAddress}
            />
            <View
              style={[
                styles.recipientStatusSlot,
                largeText && styles.recipientStatusSlotLargeText,
              ]}
            >
              {recipientFeedback ??
                (!props.canUseMax ? (
                  <Text style={styles.hintInline}>
                    {props.amountsHidden
                      ? "Show balances in Wallet to use Max."
                      : "Choose a recipient to calculate Max."}
                  </Text>
                ) : null)}
            </View>
            <View style={styles.recipientActions}>
              <WrenButton
                ref={recipientActionRef}
                accessibilityLabel="Choose a Wren account or saved contact"
                label="Address book"
                icon={
                  <WrenIcon
                    name="contacts"
                    color={wrenColors.textSecondary}
                    size={18}
                  />
                }
                fillHeight
                onPress={props.onOpenContacts}
                style={styles.secondaryButton}
                variant="secondary"
              />
              <WrenButton
                ref={scannerActionRef}
                accessibilityLabel="Scan a recipient address"
                label="Scan"
                icon={
                  <WrenIcon
                    name="qr"
                    color={wrenColors.textSecondary}
                    size={18}
                  />
                }
                fillHeight
                onPress={props.onOpenScanner}
                style={styles.secondaryButton}
                variant="secondary"
              />
            </View>
            {props.recentRecipientSuggestions}
          </>
        )}
      </WrenFormSection>
      {props.feeControl ? (
        <WrenFormSection embedded title="Fee">
          {props.feeControl}
        </WrenFormSection>
      ) : null}
    </WrenFilmFrame>
  );
});

function ResolvedRecipient({
  address,
  copied,
  detail,
  onCopy,
}: {
  readonly address: string;
  readonly copied: boolean;
  readonly detail: string;
  readonly onCopy: () => void;
}) {
  return (
    <View style={styles.resolvedRecipient}>
      <View style={styles.resolvedRecipientCopy}>
        <Text numberOfLines={1} style={styles.unverified}>
          {detail}
        </Text>
        <Text
          accessibilityLabel={`Resolved address ${address}`}
          numberOfLines={1}
          style={styles.resolvedAddress}
        >
          {compactAddress(address)}
        </Text>
      </View>
      <Pressable
        accessibilityLabel={
          copied ? "Full address copied" : "Copy full address"
        }
        accessibilityRole="button"
        onPress={onCopy}
        style={({ pressed }) => [
          styles.copyRecipientButton,
          pressed && styles.pressed,
        ]}
      >
        <WrenIcon
          name={copied ? "check" : "copy"}
          color={copied ? wrenColors.success : wrenColors.gold}
          size={17}
        />
        <Text style={styles.copyRecipientText}>
          {copied ? "Copied" : "Copy"}
        </Text>
      </Pressable>
      <Text accessibilityLiveRegion="polite" style={styles.visuallyHidden}>
        {copied ? "Full address copied." : ""}
      </Text>
    </View>
  );
}

export function SendRecipientPicker({
  accountLabels,
  accounts,
  contacts,
  onChooseAccount,
  onChooseContact,
  onClose,
  onShown,
  open,
}: {
  readonly accountLabels: Readonly<Record<string, string>>;
  readonly accounts: readonly Account[];
  readonly contacts: readonly Contact[];
  readonly onChooseAccount: (account: Account) => void;
  readonly onChooseContact: (contact: Contact) => void;
  readonly onClose: () => void;
  readonly onShown: () => void;
  readonly open: boolean;
}) {
  const [query, setQuery] = useState("");
  const choices = useMemo(
    () => sendRecipientChoices(accounts, accountLabels, contacts, query),
    [accountLabels, accounts, contacts, query],
  );

  return (
    <WrenSheet
      onClose={onClose}
      onShown={onShown}
      scroll={false}
      title="Choose recipient"
      visible={open}
    >
      <View style={styles.contactSearch}>
        <WrenInput
          autoCapitalize="none"
          autoCorrect={false}
          label="Search accounts and contacts"
          maxLength={120}
          onChangeText={setQuery}
          placeholder="Name, address, or note"
          returnKeyType="search"
          value={query}
        />
        {query.trim().length > 0 ? (
          <Text
            accessibilityLiveRegion="polite"
            style={styles.contactSearchStatus}
          >
            {choices.length} {choices.length === 1 ? "result" : "results"}
          </Text>
        ) : null}
      </View>
      <WrenFilmFrame style={styles.recipientCard}>
        <FlatList
          contentContainerStyle={styles.contactList}
          data={choices}
          ItemSeparatorComponent={RecipientSeparator}
          keyExtractor={(choice) =>
            choice.kind === "account"
              ? `account:${choice.account.id}`
              : `contact:${choice.contact.id}`
          }
          keyboardShouldPersistTaps="handled"
          ListEmptyComponent={
            <Text style={styles.hint}>
              No accounts or contacts match that search.
            </Text>
          }
          renderItem={({ index, item }) => {
            const previous = choices[index - 1];
            const showSection = !previous || previous.kind !== item.kind;
            return (
              <View>
                {showSection ? (
                  <Text style={styles.recipientSectionLabel}>
                    {item.kind === "account" ? "Wren accounts" : "Contacts"}
                  </Text>
                ) : null}
                <RecipientChoiceRow
                  choice={item}
                  onChooseAccount={onChooseAccount}
                  onChooseContact={onChooseContact}
                />
              </View>
            );
          }}
        />
      </WrenFilmFrame>
    </WrenSheet>
  );
}

function RecipientSeparator() {
  return <View style={styles.recipientSeparator} />;
}

function RecipientChoiceRow({
  choice,
  onChooseAccount,
  onChooseContact,
}: Readonly<{
  choice: SendRecipientChoice;
  onChooseAccount: (account: Account) => void;
  onChooseContact: (contact: Contact) => void;
}>) {
  const label = choice.kind === "account" ? choice.label : choice.contact.label;
  const address =
    choice.kind === "account" ? choice.account.address : choice.contact.address;
  const detail =
    choice.kind === "account"
      ? choice.account.type === "watch"
        ? "Watch-only account"
        : "Wren account"
      : (contactProvenance(choice.contact) ??
        "Saved contact · not verified by Wren");
  return (
    <Pressable
      accessibilityLabel={`${label}, ${address}, ${detail}`}
      accessibilityRole="button"
      onPress={() => {
        if (choice.kind === "account") onChooseAccount(choice.account);
        else onChooseContact(choice.contact);
      }}
      style={({ pressed }) => [styles.contactRow, pressed && styles.pressed]}
    >
      <Text style={styles.contactLabel}>{label}</Text>
      <SendAddress value={address} />
      <Text style={styles.unverified}>{detail}</Text>
    </Pressable>
  );
}

export function SendAddressScanner({
  acceptsNativeAmount = false,
  error,
  focused,
  mismatch,
  onCancel,
  onCameraError,
  onLifecycleInactive,
  onScan,
  onShown,
  onTryAgain,
  open,
  scannedNetworkName,
  selectedNetworkName,
}: {
  readonly acceptsNativeAmount?: boolean;
  readonly error: string | undefined;
  readonly focused: boolean;
  readonly mismatch:
    Extract<AddressQrChainMatch, { kind: "chain-mismatch" }> | undefined;
  readonly onCancel: () => void;
  readonly onCameraError: () => void;
  readonly onLifecycleInactive: () => void;
  readonly onScan: (result: BarcodeScanningResult) => void;
  readonly onShown: () => void;
  readonly onTryAgain: () => void;
  readonly open: boolean;
  readonly scannedNetworkName: (chainId: string) => string;
  readonly selectedNetworkName: string;
}) {
  const paused = Boolean(error || mismatch);

  return (
    <WrenSheet
      onClose={onCancel}
      onShown={onShown}
      title="Scan recipient address"
      visible={open}
    >
      <WrenCameraScanner
        focused={focused}
        instruction={
          acceptsNativeAmount
            ? "Scan a Wren receive QR or EVM address."
            : "Scan a bare address or address-only Ethereum URI."
        }
        onBarcodeScanned={onScan}
        onCameraError={onCameraError}
        onLifecycleInactive={() => {
          // Native callbacks from a blurred/backgrounded preview must not apply.
          onLifecycleInactive();
        }}
        onCancel={onCancel}
        paused={paused}
        title="Recipient QR"
        visible={open}
      >
        {error ? (
          <View style={styles.scanFeedback}>
            <Text accessibilityRole="alert" style={styles.warning}>
              {error}
            </Text>
            <WrenButton
              label="Scan again"
              onPress={onTryAgain}
              variant="secondary"
            />
            <WrenButton label="Cancel" onPress={onCancel} variant="secondary" />
          </View>
        ) : null}
        {mismatch ? (
          <View style={styles.scanFeedback}>
            <Text accessibilityRole="alert" style={styles.warning}>
              This QR names a different network. Its address cannot be used
              here.
            </Text>
            <Text style={styles.unverified}>
              This address URI is for{" "}
              {scannedNetworkName(mismatch.scannedChainId)}. Your selected
              network is {selectedNetworkName}.
            </Text>
            <WrenButton
              label="Keep scanning"
              onPress={onTryAgain}
              variant="secondary"
            />
            <WrenButton label="Cancel" onPress={onCancel} variant="secondary" />
          </View>
        ) : null}
        {!paused ? (
          <WrenButton label="Cancel" onPress={onCancel} variant="secondary" />
        ) : null}
      </WrenCameraScanner>
    </WrenSheet>
  );
}

export function SendNetworkIdentity({
  chainId,
  name,
  symbol,
  testnet,
}: {
  readonly chainId: string;
  readonly name: string;
  readonly symbol: string;
  readonly testnet: boolean;
}) {
  return (
    <View
      accessible
      accessibilityLabel={`${name}, ${symbol}, ${chainId}${testnet ? ", test network" : ""}`}
      style={styles.networkIdentity}
    >
      <AssetMark chainId={chainId} native showChain={false} symbol={symbol} />
      <View style={styles.networkCopy}>
        <Text style={styles.value}>{name}</Text>
        <Text style={styles.networkMetadata}>
          {symbol} · {chainId}
          {testnet ? " · Test network" : ""}
        </Text>
      </View>
    </View>
  );
}

export function SendAddress({ value }: { readonly value: string }) {
  return (
    <Text
      accessibilityLabel={`Wallet address ${value}`}
      numberOfLines={1}
      style={styles.address}
    >
      {compactAddress(value)}
    </Text>
  );
}

export function SendFeeControl({
  busy,
  custom,
  disabled,
  onPress,
}: Readonly<{
  busy: boolean;
  custom: boolean;
  disabled: boolean;
  onPress: () => void;
}>) {
  return (
    <Pressable
      accessibilityHint="Opens exact EIP-1559 fee controls"
      accessibilityLabel={`Network fee, ${custom ? "custom" : "automatic"}`}
      accessibilityRole="button"
      accessibilityState={{ busy, disabled }}
      disabled={disabled || busy}
      onPress={onPress}
      style={({ pressed }) => [
        styles.feeControl,
        pressed && styles.feeControlPressed,
        (disabled || busy) && styles.feeControlDisabled,
      ]}
    >
      <Text style={styles.feeControlLabel}>Network fee</Text>
      <Text style={styles.feeControlValue}>
        {busy ? "Checking…" : custom ? "Custom  ›" : "Automatic  ›"}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  amountInput: { fontSize: 26, lineHeight: 34, minHeight: 68 },
  value: {
    ...wrenTextStyles.body,
    color: wrenColors.textPrimary,
    fontFamily: wrenFonts.uiMedium,
  },
  address: {
    ...wrenTextStyles.mono,
    color: wrenColors.textPrimary,
    marginTop: wrenSpace[1],
  },
  field: { gap: wrenSpace[2] },
  /* Shared section-label recipe, identical to WrenLedger section titles. */
  fieldLabel: {
    color: wrenColors.textMuted,
    fontFamily: wrenFonts.uiSemibold,
    fontSize: 12,
    letterSpacing: 1.4,
    lineHeight: 16,
    textTransform: "uppercase",
  },
  formSection: { gap: wrenSpace[2] },
  hint: {
    ...wrenTextStyles.small,
    color: wrenColors.textTertiary,
    marginTop: wrenSpace[2],
  },
  warning: {
    ...wrenTextStyles.small,
    color: wrenColors.warning,
    marginTop: wrenSpace[2],
  },
  hintInline: { ...wrenTextStyles.small, color: wrenColors.textTertiary },
  warningInline: { ...wrenTextStyles.small, color: wrenColors.warning },
  unverified: {
    ...wrenTextStyles.caption,
    color: wrenColors.textMuted,
    marginTop: wrenSpace[2],
  },
  availableRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: wrenSpace[3],
    justifyContent: "space-between",
  },
  availableRowLargeText: { alignItems: "center", flexDirection: "row" },
  availableText: {
    ...wrenTextStyles.small,
    color: wrenColors.textTertiary,
    flex: 1,
  },
  maxButton: { alignSelf: "center", minWidth: 72 },
  resolvedRecipient: {
    alignItems: "center",
    flexDirection: "row",
    gap: wrenSpace[3],
    minHeight: 48,
  },
  recipientStatusSlot: {
    justifyContent: "center",
    minHeight: 48,
  },
  recipientStatusSlotLargeText: { minHeight: 56 },
  resolvedRecipientCopy: { flex: 1, minWidth: 0 },
  resolvedAddress: {
    ...wrenTextStyles.mono,
    color: wrenColors.textPrimary,
    marginTop: wrenSpace[1],
  },
  copyRecipientButton: {
    alignItems: "center",
    justifyContent: "center",
    flexDirection: "row",
    gap: wrenSpace[1],
    minHeight: 48,
    minWidth: 56,
    paddingHorizontal: wrenSpace[2],
  },
  copyRecipientText: {
    ...wrenTextStyles.small,
    color: wrenColors.gold,
    fontFamily: wrenFonts.uiSemibold,
  },
  visuallyHidden: {
    height: 1,
    opacity: 0,
    overflow: "hidden",
    position: "absolute",
    width: 1,
  },
  secondaryButton: {
    flex: 1,
  },
  recipientActions: { flexDirection: "row", gap: wrenSpace[2] },
  inlineButton: {
    alignSelf: "flex-start",
    justifyContent: "center",
    minHeight: 48,
    marginTop: wrenSpace[2],
  },
  inlineText: {
    ...wrenTextStyles.small,
    color: wrenColors.gold,
    fontFamily: wrenFonts.uiSemibold,
  },
  pressed: { opacity: 0.72 },
  networkIdentity: {
    alignItems: "center",
    flexDirection: "row",
    gap: wrenSpace[3],
    minHeight: 48,
  },
  networkCopy: { flex: 1 },
  networkMetadata: {
    ...wrenTextStyles.caption,
    color: wrenColors.textMuted,
    marginTop: 2,
  },
  authoritySummary: {
    gap: wrenSpace[1],
    paddingRight: 72,
    paddingVertical: wrenSpace[1],
  },
  authoritySummaryPressed: { backgroundColor: wrenColors.hover },
  feeControl: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
    minHeight: wrenTargets.action,
    paddingVertical: wrenSpace[2],
  },
  feeControlPressed: { backgroundColor: wrenColors.hover },
  feeControlDisabled: { opacity: 0.62 },
  feeControlLabel: {
    ...wrenTextStyles.small,
    color: wrenColors.textMuted,
    fontFamily: wrenFonts.uiMedium,
  },
  feeControlValue: {
    ...wrenTextStyles.small,
    color: wrenColors.gold,
    fontFamily: wrenFonts.uiSemibold,
  },
  changeAsset: {
    ...wrenTextStyles.small,
    color: wrenColors.gold,
    fontFamily: wrenFonts.uiSemibold,
    position: "absolute",
    right: 0,
    top: wrenSpace[2],
  },
  authorityAddress: {
    ...wrenTextStyles.caption,
    color: wrenColors.textPrimary,
    fontFamily: wrenFonts.monoRegular,
  },
  authorityLabel: {
    ...wrenTextStyles.caption,
    color: wrenColors.textMuted,
  },
  modalBody: {
    ...wrenTextStyles.small,
    color: wrenColors.textTertiary,
    marginTop: wrenSpace[2],
  },
  contactList: {
    paddingHorizontal: wrenSpace[3],
    paddingVertical: wrenSpace[2],
  },
  contactSearch: { marginTop: wrenSpace[3] },
  recipientCard: { marginTop: wrenSpace[3] },
  recipientSeparator: {
    backgroundColor: wrenColors.separator,
    height: 1,
  },
  contactSearchStatus: {
    ...wrenTextStyles.caption,
    color: wrenColors.textMuted,
    marginTop: wrenSpace[1],
  },
  recipientSectionLabel: {
    ...wrenTextStyles.caption,
    color: wrenColors.textMuted,
    fontFamily: wrenFonts.uiHeadingSemibold,
    fontSize: 14,
    lineHeight: 20,
    marginBottom: wrenSpace[1],
    marginTop: wrenSpace[2],
  },
  scanFeedback: { gap: wrenSpace[3], marginTop: wrenSpace[3] },
  contactRow: {
    minHeight: 56,
    paddingVertical: wrenSpace[2],
  },
  contactLabel: {
    ...wrenTextStyles.body,
    color: wrenColors.textPrimary,
    fontFamily: wrenFonts.uiMedium,
  },
});
