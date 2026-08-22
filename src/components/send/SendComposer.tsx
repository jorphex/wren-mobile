import type { BarcodeScanningResult } from "expo-camera";
import { forwardRef, useEffect, useMemo, useRef, useState } from "react";
import {
  AccessibilityInfo,
  findNodeHandle,
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";

import { compactContactOutsideWrenStatus } from "../../application/contactProvenancePresentation";
import { searchContacts } from "../../application/contactSearch";
import { formatBaseUnits } from "../../domain/balance";
import type { SecretAccount } from "../../domain/account";
import type { EvmChainConfig } from "../../domain/chain";
import type { Contact } from "../../domain/contact";
import type { NativeMaxQuote } from "../../domain/nativeMaxQuote";
import type {
  ParsedAddressQr,
  AddressQrChainMatch,
} from "../../domain/addressQr";
import {
  wrenColors,
  wrenFonts,
  wrenRadii,
  wrenSpace,
  wrenTextStyles,
} from "../../design/wren";
import { AssetMark } from "../assets/AssetMark";
import { MASKED_BALANCE_VALUE } from "../assets/useBalancePrivacyPresentation";
import { WrenButton } from "../WrenButton";
import { WrenCameraScanner } from "../WrenCameraScanner";
import { WrenInput } from "../WrenInput";
import { WrenLedgerSection } from "../WrenLedger";
import { WrenSheet } from "../WrenSheet";

export type ManualRecipientProvenance = "manual" | "scanned" | "ens";
export type RecipientStatus =
  "empty" | "typing" | "resolving" | "resolved" | "error";
export type RecipientError = "invalid" | "ens-no-record" | "ens-unavailable";

function amountText(
  value: bigint,
  currency: Readonly<{ decimals: number; symbol: string }>,
): string {
  return `${formatBaseUnits(value, currency.decimals)} ${currency.symbol}`;
}

function dateText(value: number): string {
  return new Date(value).toLocaleString();
}

function contactProvenance(contact: Contact): string {
  return compactContactOutsideWrenStatus(contact.checkedOutsideWrenAt);
}

export const NativeTransferComposer = forwardRef<
  Text,
  {
    readonly amountsHidden: boolean;
    readonly amountBaseUnits: bigint | undefined;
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
    readonly manualAddress: string;
    readonly manualCanonicalAddress: string | undefined;
    readonly manualRecipientProvenance: ManualRecipientProvenance;
    readonly scannedFormat: ParsedAddressQr["format"] | undefined;
    readonly maxQuote: NativeMaxQuote | undefined;
    readonly maxPrivacyHidden: boolean;
    readonly onAmountChange: (value: string) => void;
    readonly onClearRecipient: () => void;
    readonly onCopyRecipient: () => void;
    readonly onOpenContacts: () => void;
    readonly onOpenScanner: () => void;
    readonly onRefreshBalance: () => void;
    readonly onReview: () => void;
    readonly onSetManualAddress: (value: string) => void;
    readonly onUseMax: () => void;
    readonly signer: SecretAccount;
    readonly recipientValid: boolean;
    readonly recipientError: RecipientError | undefined;
    readonly recipientCopied: boolean;
    readonly recentRecipientSuggestions: React.ReactNode;
    readonly recipientStatus: RecipientStatus;
    readonly scannerOpen: boolean;
    readonly usingMax: boolean;
  }
>(function NativeTransferComposer(props, headingRef) {
  const amountRef = useRef<React.ElementRef<typeof TextInput>>(null);
  const recipientActionRef = useRef<React.ElementRef<typeof Pressable>>(null);
  const scannerActionRef = useRef<React.ElementRef<typeof Pressable>>(null);
  const contactPickerWasOpen = useRef(false);
  const scannerWasOpen = useRef(false);
  const [amountTouched, setAmountTouched] = useState(false);
  const [recipientTouched, setRecipientTouched] = useState(false);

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

  return (
    <>
      <Text ref={headingRef} accessibilityRole="header" style={styles.title}>
        New transfer
      </Text>
      <Text style={styles.body}>
        Prepare a transfer. Nothing is signed or sent here.
      </Text>
      <Field label="Network">
        <SendNetworkIdentity
          chainId={props.chain.id}
          name={props.chain.name}
          symbol={props.chain.nativeCurrency.symbol}
          testnet={props.chain.testnet}
        />
      </Field>
      <Field label="From">
        <SendAddress value={props.signer.address} />
        <Text style={styles.hint}>
          {props.signer.type === "seed"
            ? "Recovery phrase account"
            : "Private-key account"}
        </Text>
      </Field>
      <Field label="Send to">
        {props.contact ? (
          <>
            <SendAddress value={props.contact.address} />
            <Text style={styles.unverified}>
              {props.contact.label} · local label · not verified by Wren
            </Text>
            <Text style={styles.unverified}>
              {contactProvenance(props.contact)}
            </Text>
            <WrenButton
              label={
                props.recipientCopied
                  ? "Full address copied"
                  : "Copy full address"
              }
              onPress={props.onCopyRecipient}
              style={styles.copyRecipientButton}
              variant="secondary"
            />
            {props.recipientCopied ? (
              <Text accessibilityLiveRegion="polite" style={styles.hint}>
                Full address copied.
              </Text>
            ) : null}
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
              autoCapitalize="none"
              autoCorrect={false}
              label="Recipient EVM address or ENS name"
              labelVisible={false}
              onChangeText={props.onSetManualAddress}
              onBlur={() => {
                setRecipientTouched(true);
              }}
              onSubmitEditing={() => amountRef.current?.focus()}
              placeholder="0x… or name.eth"
              returnKeyType="next"
              spellCheck={false}
              valueRole="technical"
              value={props.manualAddress}
            />
            <Text style={styles.unverified}>
              Enter a full address or an ENS name.
            </Text>
            {props.manualCanonicalAddress ? (
              <>
                <Text style={styles.unverified}>
                  {props.manualRecipientProvenance === "ens"
                    ? `ENS ${props.manualAddress.trim()} · resolved on Ethereum Mainnet`
                    : props.manualRecipientProvenance === "scanned"
                      ? props.scannedFormat === "ethereum-uri"
                        ? "Scanned address-only Ethereum URI"
                        : "Scanned bare address"
                      : "Manual address"}
                </Text>
                <SendAddress value={props.manualCanonicalAddress} />
                <WrenButton
                  label={
                    props.recipientCopied
                      ? "Full address copied"
                      : "Copy full address"
                  }
                  onPress={props.onCopyRecipient}
                  style={styles.copyRecipientButton}
                  variant="secondary"
                />
                {props.recipientCopied ? (
                  <Text accessibilityLiveRegion="polite" style={styles.hint}>
                    Full address copied.
                  </Text>
                ) : null}
              </>
            ) : null}
            <View style={styles.recipientActions}>
              <Pressable
                ref={recipientActionRef}
                accessibilityRole="button"
                onPress={props.onOpenContacts}
                style={styles.secondaryButton}
              >
                <Text style={styles.secondaryText}>Choose saved contact</Text>
              </Pressable>
              <Pressable
                ref={scannerActionRef}
                accessibilityRole="button"
                onPress={props.onOpenScanner}
                style={styles.secondaryButton}
              >
                <Text style={styles.secondaryText}>Scan address</Text>
              </Pressable>
            </View>
            {props.recentRecipientSuggestions}
            {props.recipientStatus === "resolving" ? (
              <Text accessibilityLiveRegion="polite" style={styles.hint}>
                Resolving ENS…
              </Text>
            ) : null}
          </>
        )}
        {!props.recipientValid &&
        (recipientTouched || props.recipientStatus === "error") ? (
          <Text accessibilityRole="alert" style={styles.warning}>
            {props.recipientStatus === "error"
              ? props.recipientError === "ens-unavailable"
                ? "ENS lookup is unavailable. Enter the full address or try again."
                : props.recipientError === "ens-no-record"
                  ? "This ENS name has no address. Enter the full address instead."
                  : "Enter a valid, nonzero EVM address or ENS name."
              : props.manualAddress.trim().length > 0
                ? "Enter a valid, nonzero EVM address or wait for ENS."
                : "Enter a full EVM address or choose a saved contact."}
          </Text>
        ) : null}
      </Field>
      <Field label="Amount">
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
            if (props.canReview) props.onReview();
          }}
          placeholder="0"
          returnKeyType="done"
          valueRole="technical"
          value={props.amountDecimal}
        />
        <Text accessibilityLiveRegion="polite" style={styles.hint}>
          Available:{" "}
          {props.amountsHidden ? MASKED_BALANCE_VALUE : props.balanceText}
        </Text>
        <WrenButton
          busy={props.usingMax}
          busyLabel="Calculating Max…"
          disabled={!props.canUseMax}
          label="Use Max"
          onPress={props.onUseMax}
          style={styles.maxButton}
          variant="secondary"
        />
        <Text
          accessibilityLiveRegion={props.maxQuote ? "polite" : undefined}
          style={styles.hint}
        >
          {props.maxPrivacyHidden
            ? "Max details are hidden while balances are hidden."
            : props.maxQuote
              ? `Max reserves up to ${amountText(props.maxQuote.evidence.maximumFee, props.chain.nativeCurrency)} for network fees. A remainder may stay if the actual fee is lower. Quote expires ${dateText(props.maxQuote.evidence.expiresAtMs)}.`
              : "Max reserves the worst-case network fee. A remainder may stay if the actual fee is lower. The quote expires before the final check."}
        </Text>
        {props.maxPrivacyHidden ? (
          <Text accessibilityLiveRegion="polite" style={styles.hint}>
            Show balances to use Max.
          </Text>
        ) : null}
        {amountTouched &&
        props.amountBaseUnits !== undefined &&
        props.amountBaseUnits === 0n ? (
          <Text accessibilityRole="alert" style={styles.warning}>
            Amount must be greater than zero.
          </Text>
        ) : null}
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
        {props.balanceUnavailable ? (
          <>
            <Text accessibilityRole="alert" style={styles.warning}>
              Balance is unavailable, so review cannot continue.
            </Text>
            <Pressable
              accessibilityLabel="Refresh balance"
              accessibilityRole="button"
              onPress={props.onRefreshBalance}
              style={styles.inlineButton}
            >
              <Text style={styles.inlineText}>Refresh balance</Text>
            </Pressable>
          </>
        ) : null}
      </Field>
    </>
  );
});

export function SendContactPicker({
  contacts,
  onChoose,
  onClose,
  onShown,
  open,
}: {
  readonly contacts: readonly Contact[];
  readonly onChoose: (contact: Contact) => void;
  readonly onClose: () => void;
  readonly onShown: () => void;
  readonly open: boolean;
}) {
  const [query, setQuery] = useState("");
  const visibleContacts = useMemo(
    () => searchContacts(contacts, query),
    [contacts, query],
  );

  return (
    <WrenSheet
      onClose={onClose}
      onShown={onShown}
      scroll={false}
      title="Saved contacts"
      visible={open}
    >
      <Text style={styles.modalBody}>
        Names are local labels, not verification. Review the full address.
      </Text>
      <View style={styles.contactSearch}>
        <WrenInput
          autoCapitalize="none"
          autoCorrect={false}
          label="Search saved contacts"
          maxLength={120}
          onChangeText={setQuery}
          placeholder="Name, address, or note"
          returnKeyType="search"
          value={query}
        />
        <Text
          accessibilityLiveRegion="polite"
          style={styles.contactSearchStatus}
        >
          {visibleContacts.length}{" "}
          {visibleContacts.length === 1 ? "contact" : "contacts"}
        </Text>
      </View>
      <FlatList
        contentContainerStyle={styles.contactList}
        data={visibleContacts}
        keyExtractor={(contact) => contact.id}
        keyboardShouldPersistTaps="handled"
        ListEmptyComponent={
          <Text style={styles.hint}>
            {contacts.length === 0
              ? "No saved contacts."
              : "No saved contacts match that search."}
          </Text>
        }
        renderItem={({ item }) => (
          <Pressable
            accessibilityLabel={`${item.label}, ${item.address}, local label, ${contactProvenance(item)}, not verified by Wren`}
            accessibilityRole="button"
            onPress={() => onChoose(item)}
            style={({ pressed }) => [
              styles.contactRow,
              pressed && styles.pressed,
            ]}
          >
            <Text style={styles.contactLabel}>{item.label}</Text>
            <SendAddress value={item.address} />
            <Text style={styles.unverified}>{contactProvenance(item)}</Text>
          </Pressable>
        )}
      />
    </WrenSheet>
  );
}

export function SendAddressScanner({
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
      scroll={false}
      title="Scan recipient address"
      visible={open}
    >
      <WrenCameraScanner
        focused={focused}
        instruction="Scan a bare address or address-only Ethereum URI."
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

function Field({
  children,
  label,
}: {
  readonly children: React.ReactNode;
  readonly label: string;
}) {
  return (
    <WrenLedgerSection title={label}>
      <View style={styles.formSection}>{children}</View>
    </WrenLedgerSection>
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
    <Text selectable style={styles.address}>
      {value}
    </Text>
  );
}

const styles = StyleSheet.create({
  title: wrenTextStyles.title,
  body: {
    ...wrenTextStyles.body,
    color: wrenColors.textSecondary,
    marginTop: wrenSpace[2],
  },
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
  formSection: { gap: wrenSpace[3], paddingVertical: wrenSpace[3] },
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
  unverified: {
    ...wrenTextStyles.caption,
    color: wrenColors.textMuted,
    marginTop: wrenSpace[2],
  },
  maxButton: { alignSelf: "flex-start", marginTop: wrenSpace[2] },
  copyRecipientButton: { alignSelf: "flex-start", marginTop: wrenSpace[2] },
  secondaryButton: {
    alignItems: "center",
    borderColor: wrenColors.borderStrong,
    borderRadius: wrenRadii.control,
    borderWidth: 1,
    justifyContent: "center",
    marginTop: wrenSpace[2],
    minHeight: 48,
    paddingHorizontal: wrenSpace[4],
  },
  secondaryText: {
    ...wrenTextStyles.small,
    color: wrenColors.textPrimary,
    fontFamily: wrenFonts.uiSemibold,
  },
  recipientActions: { gap: wrenSpace[2] },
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
  modalBody: {
    ...wrenTextStyles.small,
    color: wrenColors.textTertiary,
    marginTop: wrenSpace[2],
  },
  contactList: { paddingTop: wrenSpace[3] },
  contactSearch: { marginTop: wrenSpace[3] },
  contactSearchStatus: {
    ...wrenTextStyles.caption,
    color: wrenColors.textMuted,
    marginTop: wrenSpace[1],
  },
  scanFeedback: { gap: wrenSpace[3], marginTop: wrenSpace[3] },
  contactRow: {
    borderBottomColor: wrenColors.borderSubtle,
    borderBottomWidth: StyleSheet.hairlineWidth,
    minHeight: 64,
    paddingVertical: wrenSpace[3],
  },
  contactLabel: {
    ...wrenTextStyles.body,
    color: wrenColors.textPrimary,
    fontFamily: wrenFonts.uiMedium,
  },
});
