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

import type { SecretAccount } from "../../domain/account";
import type { Erc20AssetDefinition } from "../../domain/asset";
import type { EvmChainConfig } from "../../domain/chain";
import type { Contact } from "../../domain/contact";
import { compactAddress } from "../../design/addressPresentation";
import { networkPresentationName } from "../../design/networkPresentation";
import {
  useWrenLargeTextLayout,
  wrenColors,
  wrenFonts,
  wrenSpace,
  wrenTextStyles,
} from "../../design/wren";
import { AssetMark } from "../assets/AssetMark";
import { WrenButton } from "../WrenButton";
import { WrenFormSection } from "../WrenLedger";
import { WrenInput } from "../WrenInput";
import { WrenNotice } from "../WrenNotice";
import { WrenFilmFrame } from "../WrenSurface";
import {
  SendAddress,
  type ManualRecipientProvenance,
  type RecipientError,
  type RecipientStatus,
} from "./SendComposer";

export const Erc20TransferComposer = forwardRef<
  Text,
  Readonly<{
    accountValuesHidden: boolean;
    amountDecimal: string;
    amountTooHigh: boolean;
    availableAmount: string;
    canUseMax: boolean;
    chain: EvmChainConfig;
    definition: Erc20AssetDefinition;
    feeControl: ReactNode;
    onAmountChange: (value: string) => void;
    onUseMax: () => void;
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
    signerLabel?: string;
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
          ? "ENS"
          : props.recipientSource === "scanned"
            ? "Scanned address"
            : "Recipient address"}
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
    <WrenFilmFrame>
      <Text
        ref={headingRef}
        accessibilityRole="header"
        style={styles.visuallyHidden}
      >
        Send token
      </Text>
      <WrenFormSection embedded title="Asset">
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
          <View style={styles.assetIdentity}>
            <AssetMark
              chainId={props.chain.id}
              contractAddress={props.definition.contractAddress}
              symbol={props.definition.symbol}
            />
            <Text style={styles.authorityPrimary}>
              {props.definition.symbol} · {networkName}
            </Text>
          </View>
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
        <View style={styles.formSection}>
          <View
            style={[styles.amountRow, largeText && styles.amountRowLargeText]}
          >
            <View style={styles.amountInputGroup}>
              <WrenInput
                ref={amountRef}
                autoCorrect={false}
                inputMode="decimal"
                keyboardType="decimal-pad"
                label={`Amount in ${props.definition.symbol}`}
                labelVisible={false}
                onChangeText={props.onAmountChange}
                onSubmitEditing={() =>
                  props.selectedContact
                    ? Keyboard.dismiss()
                    : recipientRef.current?.focus()
                }
                returnKeyType={props.selectedContact ? "done" : "next"}
                placeholder="0"
                style={styles.amountInput}
                value={props.amountDecimal}
                valueRole="technical"
              />
            </View>
            <WrenButton
              disabled={!props.canUseMax}
              label="Max"
              onPress={props.onUseMax}
              style={styles.maxButton}
              variant="secondary"
            />
          </View>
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
      </WrenFormSection>
      <WrenFormSection embedded title="Recipient">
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
                onSubmitEditing={() => Keyboard.dismiss()}
                placeholder="0x… or name.eth"
                returnKeyType="done"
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
                  accessibilityLabel="Choose a Wren account or saved contact"
                  label="Address book"
                  fillHeight
                  onPress={props.onChooseContact}
                  style={styles.recipientAction}
                  variant="secondary"
                />
                <WrenButton
                  label="Scan"
                  fillHeight
                  onPress={props.onScan}
                  style={styles.recipientAction}
                  variant="secondary"
                />
              </View>
              {props.recentRecipientSuggestions}
            </>
          )}
        </View>
      </WrenFormSection>
      <WrenFormSection embedded title="Fee">
        {props.feeControl}
      </WrenFormSection>
    </WrenFilmFrame>
  );
});

const styles = StyleSheet.create({
  amountInput: { fontSize: 26, lineHeight: 34, minHeight: 68 },
  composerSection: { gap: wrenSpace[2] },
  sectionLabel: {
    ...wrenTextStyles.caption,
    color: wrenColors.textMuted,
    fontFamily: wrenFonts.uiSemibold,
    letterSpacing: 0.2,
    textTransform: "uppercase",
  },
  formSection: { gap: wrenSpace[2] },
  amountRow: { alignItems: "stretch", flexDirection: "row", gap: wrenSpace[2] },
  amountRowLargeText: { flexDirection: "column" },
  amountInputGroup: { flex: 1 },
  maxButton: { minWidth: 72 },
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
  assetIdentity: {
    flexDirection: "row",
    alignItems: "center",
    gap: wrenSpace[3],
  },
  authorityPrimary: {
    flexShrink: 1,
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
