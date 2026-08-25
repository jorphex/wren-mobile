import { forwardRef, type ReactNode, useEffect, useRef, useState } from "react";
import {
  Keyboard,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";

import { formatAssetAmount } from "../../application/assetPortfolio";
import type { SecretAccount } from "../../domain/account";
import type { Erc20AssetDefinition } from "../../domain/asset";
import type { EvmChainConfig } from "../../domain/chain";
import type { Contact } from "../../domain/contact";
import type { Erc20TransferPreflight } from "../../domain/erc20TransferPreflight";
import { formatBaseUnits } from "../../domain/balance";
import { compactAddress } from "../../design/addressPresentation";
import { networkPresentationName } from "../../design/networkPresentation";
import {
  useWrenLargeTextLayout,
  wrenColors,
  wrenFonts,
  wrenSpace,
  wrenTextStyles,
} from "../../design/wren";
import { MASKED_BALANCE_VALUE } from "../assets/useBalancePrivacyPresentation";
import { WrenButton } from "../WrenButton";
import { WrenFactRow, WrenFormSection, WrenLedgerSection } from "../WrenLedger";
import { WrenInput } from "../WrenInput";
import { WrenNotice } from "../WrenNotice";
import {
  SendAddress,
  type ManualRecipientProvenance,
  type RecipientError,
  type RecipientStatus,
} from "./SendComposer";

function amountText(
  value: bigint,
  currency: Readonly<{ decimals: number; symbol: string }>,
): string {
  return `${formatBaseUnits(value, currency.decimals)} ${currency.symbol}`;
}

export const Erc20FinalCheck = forwardRef<
  Text,
  Readonly<{
    accountValuesHidden: boolean;
    chain: EvmChainConfig;
    definition: Erc20AssetDefinition;
    preflight: Erc20TransferPreflight;
    signer: SecretAccount;
  }>
>(function Erc20FinalCheck(
  { accountValuesHidden, chain, definition, preflight },
  headingRef,
) {
  return (
    <>
      <Text ref={headingRef} accessibilityRole="header" style={styles.title}>
        Review token transfer
      </Text>
      <WrenLedgerSection title="Transfer">
        <WrenFactRow
          label="Token amount"
          value={
            accountValuesHidden
              ? MASKED_BALANCE_VALUE
              : formatAssetAmount(
                  preflight.transfer.amount,
                  definition.decimals,
                  definition.symbol,
                )
          }
        />
        <WrenFactRow
          label="Maximum network fee"
          value={
            accountValuesHidden
              ? MASKED_BALANCE_VALUE
              : amountText(
                  preflight.nativeFeeCoverage.maximumFee,
                  chain.nativeCurrency,
                )
          }
        />
        <WrenFactRow
          label="Send to"
          value={preflight.transfer.recipient}
          valueRole="technical"
        />
        <WrenFactRow
          detail={chain.nativeCurrency.symbol}
          label="Network"
          value={chain.name}
        />
        <WrenFactRow
          detail={
            preflight.token.source === "reviewed-catalog"
              ? "Wren reviewed catalog"
              : "Added by you · metadata unverified"
          }
          label="Token"
          value={`${definition.name} · ${definition.symbol}`}
        />
      </WrenLedgerSection>
    </>
  );
});

export const Erc20TransferComposer = forwardRef<
  Text,
  Readonly<{
    accountValuesHidden: boolean;
    amountDecimal: string;
    amountTooHigh: boolean;
    availableAmount: string;
    chain: EvmChainConfig;
    definition: Erc20AssetDefinition;
    onAmountChange: (value: string) => void;
    onChooseAsset: () => void;
    onChooseContact: () => void;
    onChooseOtherRecipient: () => void;
    onRecipientChange: (value: string) => void;
    onScan: () => void;
    recentRecipientSuggestions: ReactNode;
    recipientError: RecipientError | undefined;
    recipientSource: ManualRecipientProvenance;
    recipientStatus: RecipientStatus;
    recipientText: string;
    resolvedRecipientAddress: string | undefined;
    selectedContact: Contact | undefined;
    signer: SecretAccount;
  }>
>(function Erc20TransferComposer(props, headingRef) {
  const networkName = networkPresentationName(props.chain.id, props.chain.name);
  const recipientRef = useRef<TextInput>(null);
  const amountRef = useRef<TextInput>(null);
  const [recipientSelection, setRecipientSelection] = useState<
    { start: number; end: number } | undefined
  >(undefined);
  const largeText = useWrenLargeTextLayout();
  useEffect(() => {
    if (Platform.OS !== "android") return;
    const subscription = Keyboard.addListener("keyboardDidHide", () => {
      recipientRef.current?.blur();
      amountRef.current?.blur();
    });
    return () => subscription.remove();
  }, []);
  const recipientFeedback = props.resolvedRecipientAddress ? (
    <View style={styles.resolvedRecipient}>
      <Text numberOfLines={1} style={styles.resolvedLabel}>
        {props.recipientSource === "ens"
          ? "ENS resolved on Ethereum Mainnet"
          : props.recipientSource === "scanned"
            ? "Scanned address"
            : "Manual address"}
      </Text>
      <SendAddress value={props.resolvedRecipientAddress} />
    </View>
  ) : props.recipientStatus === "resolving" ? (
    <Text accessibilityLiveRegion="polite" style={styles.hint}>
      Resolving ENS…
    </Text>
  ) : props.recipientStatus === "error" ? (
    <Text accessibilityRole="alert" style={styles.warning}>
      {props.recipientError === "ens-no-record"
        ? "No address found for this ENS name."
        : props.recipientError === "ens-unavailable"
          ? "ENS is unavailable. Enter the full address or try again."
          : "Enter a valid, nonzero EVM address or ENS name."}
    </Text>
  ) : null;
  return (
    <>
      <Text
        ref={headingRef}
        accessibilityRole="header"
        style={styles.visuallyHidden}
      >
        Send token
      </Text>
      <WrenFormSection title="Transfer">
        <ComposerSection title="Recipient">
          <View style={styles.formSection}>
            {props.selectedContact ? (
              <>
                <Text style={styles.value}>{props.selectedContact.label}</Text>
                <SendAddress value={props.selectedContact.address} />
                <WrenButton
                  label="Choose another recipient"
                  onPress={props.onChooseOtherRecipient}
                  variant="secondary"
                />
              </>
            ) : (
              <>
                <WrenInput
                  ref={recipientRef}
                  autoCapitalize="none"
                  autoCorrect={false}
                  label="Recipient EVM address or ENS name"
                  labelVisible={false}
                  onBlur={() => setRecipientSelection({ start: 0, end: 0 })}
                  onChangeText={props.onRecipientChange}
                  onFocus={() => setRecipientSelection(undefined)}
                  onSubmitEditing={() => amountRef.current?.focus()}
                  placeholder="0x… or name.eth"
                  returnKeyType="next"
                  selection={recipientSelection}
                  value={props.recipientText}
                  valueRole="technical"
                />
                <View
                  style={[
                    styles.recipientStatusSlot,
                    largeText && styles.recipientStatusSlotLargeText,
                  ]}
                >
                  {recipientFeedback}
                </View>
                <View style={styles.recipientActions}>
                  <WrenButton
                    label="Contacts"
                    onPress={props.onChooseContact}
                    style={styles.recipientAction}
                    variant="secondary"
                  />
                  <WrenButton
                    label="Scan"
                    onPress={props.onScan}
                    style={styles.recipientAction}
                    variant="secondary"
                  />
                </View>
                {props.recentRecipientSuggestions}
              </>
            )}
          </View>
        </ComposerSection>
        <ComposerSection title="Amount">
          <View style={styles.formSection}>
            <WrenInput
              ref={amountRef}
              autoCorrect={false}
              inputMode="decimal"
              keyboardType="decimal-pad"
              label={`Amount in ${props.definition.symbol}`}
              labelVisible={false}
              onChangeText={props.onAmountChange}
              placeholder="0"
              value={props.amountDecimal}
              valueRole="technical"
            />
            <Text accessibilityLiveRegion="polite" style={styles.hint}>
              Available: {props.availableAmount}
            </Text>
            {props.amountTooHigh ? (
              <WrenNotice
                message="Enter an amount at or below the known token balance."
                title="Amount too high"
                tone="danger"
              />
            ) : null}
          </View>
        </ComposerSection>
        <ComposerSection title="Sending with">
          <Pressable
            accessibilityHint="Choose another asset or network"
            accessibilityLabel={`Sending with ${props.definition.symbol} on ${networkName}`}
            accessibilityRole="button"
            onPress={props.onChooseAsset}
            style={({ pressed }) => [
              styles.authoritySummary,
              pressed && styles.authoritySummaryPressed,
            ]}
          >
            <Text style={styles.authorityPrimary}>
              {props.definition.symbol} · {networkName}
            </Text>
            <Text style={styles.authorityLabel}>From</Text>
            <Text
              accessibilityLabel={`From ${props.signer.address}`}
              numberOfLines={1}
              style={styles.authorityAddress}
            >
              {compactAddress(props.signer.address)}
            </Text>
            <Text style={styles.changeAsset}>Change</Text>
          </Pressable>
        </ComposerSection>
      </WrenFormSection>
    </>
  );
});

function ComposerSection({
  children,
  title,
}: Readonly<{ children: ReactNode; title: string }>) {
  return (
    <View style={styles.composerSection}>
      <Text accessibilityRole="header" style={styles.sectionLabel}>
        {title}
      </Text>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  title: wrenTextStyles.title,
  composerSection: { gap: wrenSpace[2] },
  sectionLabel: {
    ...wrenTextStyles.caption,
    color: wrenColors.textMuted,
    fontFamily: wrenFonts.uiSemibold,
    letterSpacing: 0.2,
    textTransform: "uppercase",
  },
  formSection: { gap: wrenSpace[2] },
  value: {
    ...wrenTextStyles.body,
    color: wrenColors.textPrimary,
    fontFamily: wrenFonts.uiMedium,
  },
  recipientActions: { flexDirection: "row", gap: wrenSpace[2] },
  recipientAction: { flex: 1 },
  resolvedRecipient: { gap: wrenSpace[1] },
  resolvedLabel: { ...wrenTextStyles.caption, color: wrenColors.textMuted },
  recipientStatusSlot: { justifyContent: "center", minHeight: 48 },
  recipientStatusSlotLargeText: { minHeight: 64 },
  authoritySummary: {
    gap: wrenSpace[1],
    paddingRight: 72,
    paddingVertical: wrenSpace[1],
  },
  authoritySummaryPressed: { backgroundColor: wrenColors.hover },
  changeAsset: {
    ...wrenTextStyles.small,
    color: wrenColors.gold,
    fontFamily: wrenFonts.uiSemibold,
    position: "absolute",
    right: 0,
    top: wrenSpace[2],
  },
  authorityPrimary: {
    ...wrenTextStyles.body,
    color: wrenColors.textPrimary,
    fontFamily: wrenFonts.uiMedium,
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
  visuallyHidden: {
    height: 1,
    opacity: 0,
    overflow: "hidden",
    position: "absolute",
    width: 1,
  },
  hint: { ...wrenTextStyles.small, color: wrenColors.textTertiary },
  warning: { ...wrenTextStyles.small, color: wrenColors.warning },
});
