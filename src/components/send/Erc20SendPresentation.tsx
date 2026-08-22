import { forwardRef, type ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";

import { formatAssetAmount } from "../../application/assetPortfolio";
import type { SecretAccount } from "../../domain/account";
import type { Erc20AssetDefinition } from "../../domain/asset";
import type { EvmChainConfig } from "../../domain/chain";
import type { Contact } from "../../domain/contact";
import type { Erc20TransferPreflight } from "../../domain/erc20TransferPreflight";
import { formatBaseUnits } from "../../domain/balance";
import {
  useWrenLargeTextLayout,
  wrenColors,
  wrenFonts,
  wrenSpace,
  wrenTextStyles,
} from "../../design/wren";
import { MASKED_BALANCE_VALUE } from "../assets/useBalancePrivacyPresentation";
import { WrenButton } from "../WrenButton";
import { WrenFactRow, WrenLedgerSection } from "../WrenLedger";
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

function dateText(value: number): string {
  return new Date(value).toLocaleString();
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
  { accountValuesHidden, chain, definition, preflight, signer },
  headingRef,
) {
  return (
    <>
      <Text ref={headingRef} accessibilityRole="header" style={styles.title}>
        Token fee and final check
      </Text>
      <WrenNotice
        message="Native review repeats the token contract, recipient, amount, and maximum network fee."
        title="Ready for native review"
      />
      <WrenLedgerSection title="Authority">
        <WrenFactRow
          detail={`${chain.nativeCurrency.symbol} · ${chain.id}${chain.testnet ? " · Test network" : ""}`}
          label="Network"
          value={chain.name}
        />
        <WrenFactRow
          label="From"
          value={signer.address}
          valueRole="technical"
        />
        <WrenFactRow
          detail={definition.symbol}
          label="Token"
          value={definition.name}
        />
        <WrenFactRow
          detail={
            preflight.token.source === "reviewed-catalog"
              ? "Wren reviewed catalog"
              : "Added by you · metadata unverified"
          }
          label="Token contract"
          value={definition.contractAddress}
          valueRole="technical"
        />
        <WrenFactRow
          label="Send to"
          value={preflight.transfer.recipient}
          valueRole="technical"
        />
      </WrenLedgerSection>
      <WrenLedgerSection title="Cost">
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
          label="Token balance after"
          value={
            accountValuesHidden
              ? MASKED_BALANCE_VALUE
              : formatAssetAmount(
                  preflight.tokenBalance.after,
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
          label="Native balance after maximum"
          value={
            accountValuesHidden
              ? MASKED_BALANCE_VALUE
              : amountText(
                  preflight.nativeFeeCoverage.remainingMinimum,
                  chain.nativeCurrency,
                )
          }
        />
      </WrenLedgerSection>
      <WrenLedgerSection title="Evidence">
        <WrenFactRow
          label="Valid until"
          value={dateText(preflight.rail.evidence.expiresAtMs)}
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
  const largeText = useWrenLargeTextLayout();
  return (
    <>
      <Text ref={headingRef} accessibilityRole="header" style={styles.title}>
        Send token
      </Text>
      <WrenLedgerSection title="Recipient">
        <View style={styles.formSection}>
          {props.selectedContact ? (
            <>
              <Text style={styles.value}>{props.selectedContact.label}</Text>
              <SendAddress value={props.selectedContact.address} />
              <Text style={styles.unverified}>
                Local label · not verified by Wren
              </Text>
              <WrenButton
                label="Choose another recipient"
                onPress={props.onChooseOtherRecipient}
                variant="secondary"
              />
            </>
          ) : (
            <>
              <WrenInput
                autoCapitalize="none"
                autoCorrect={false}
                label="Recipient EVM address or ENS name"
                labelVisible={false}
                onChangeText={props.onRecipientChange}
                placeholder="0x… or name.eth"
                value={props.recipientText}
                valueRole="technical"
              />
              {props.recipientStatus === "resolving" ? (
                <WrenNotice
                  message="Checking this complete ENS name on Ethereum Mainnet."
                  title="Resolving ENS"
                  tone="pending"
                />
              ) : null}
              {props.resolvedRecipientAddress ? (
                <View style={styles.resolvedRecipient}>
                  <Text style={styles.resolvedLabel}>
                    {props.recipientSource === "ens"
                      ? "ENS resolved on Ethereum Mainnet"
                      : props.recipientSource === "scanned"
                        ? "Scanned address"
                        : "Manual address"}
                  </Text>
                  <SendAddress value={props.resolvedRecipientAddress} />
                </View>
              ) : null}
              {props.recipientStatus === "error" ? (
                <WrenNotice
                  message={
                    props.recipientError === "ens-no-record"
                      ? "This ENS name has no address."
                      : props.recipientError === "ens-unavailable"
                        ? "ENS lookup is unavailable. Enter the full address or try again."
                        : "Enter a valid, nonzero EVM address or ENS name."
                  }
                  title="Recipient unavailable"
                  tone="danger"
                />
              ) : null}
              <View
                style={[
                  styles.recipientActions,
                  largeText && styles.recipientActionsLargeText,
                ]}
              >
                <WrenButton
                  label="Saved contact"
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
      </WrenLedgerSection>
      <WrenLedgerSection title="Amount">
        <View style={styles.formSection}>
          <WrenInput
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
      </WrenLedgerSection>
      <WrenLedgerSection title="Sending with">
        <View style={styles.authoritySummary}>
          <Text style={styles.authorityPrimary}>
            {props.definition.symbol} · {props.chain.name}
          </Text>
          <Text style={styles.authorityLabel}>From</Text>
          <Text selectable style={styles.authorityAddress}>
            {props.signer.address}
          </Text>
        </View>
      </WrenLedgerSection>
    </>
  );
});

const styles = StyleSheet.create({
  title: wrenTextStyles.title,
  formSection: { gap: wrenSpace[3], paddingVertical: wrenSpace[2] },
  value: {
    ...wrenTextStyles.body,
    color: wrenColors.textPrimary,
    fontFamily: wrenFonts.uiMedium,
  },
  unverified: { ...wrenTextStyles.caption, color: wrenColors.textMuted },
  recipientActions: { flexDirection: "row", gap: wrenSpace[2] },
  recipientActionsLargeText: { flexDirection: "column" },
  recipientAction: { flex: 1 },
  resolvedRecipient: { gap: wrenSpace[1] },
  resolvedLabel: { ...wrenTextStyles.caption, color: wrenColors.textMuted },
  authoritySummary: { gap: wrenSpace[1], paddingVertical: wrenSpace[1] },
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
  hint: { ...wrenTextStyles.small, color: wrenColors.textTertiary },
});
