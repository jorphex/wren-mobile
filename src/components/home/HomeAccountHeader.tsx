import type { RefObject } from "react";
import {
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";

import { compactAddress } from "../../design/addressPresentation";
import {
  wrenColors,
  wrenFonts,
  wrenRadii,
  wrenSpace,
  wrenTextScale,
  wrenTextStyles,
} from "../../design/wren";
import { WrenIcon } from "../WrenIcon";

type LauncherRef = RefObject<React.ElementRef<typeof Pressable> | null>;

export function HomeAccountHeader({
  accountAddress,
  accountLauncherRef,
  accountName,
  accountType,
  addressCopied,
  networkColor,
  networkLauncherRef,
  networkName,
  networkScope,
  onCopyAddress,
  onOpenAccount,
  onOpenNetwork,
}: Readonly<{
  accountAddress: string;
  accountLauncherRef: LauncherRef;
  accountName: string;
  accountType: string;
  addressCopied: boolean;
  networkColor: string;
  networkLauncherRef: LauncherRef;
  networkName: string;
  networkScope: "all" | "home";
  onCopyAddress: () => void;
  onOpenAccount: () => void;
  onOpenNetwork: () => void;
}>) {
  const { fontScale } = useWindowDimensions();
  const largeText = fontScale >= wrenTextScale.extraLarge;
  return (
    <View style={[styles.root, largeText && styles.rootLargeText]}>
      <Pressable
        ref={accountLauncherRef}
        accessibilityHint="Open the primary account overview"
        accessibilityLabel={`${accountName}, ${accountAddress}`}
        accessibilityRole="button"
        onPress={onOpenAccount}
        style={({ pressed }) => [
          styles.account,
          largeText && styles.accountLargeText,
          pressed && styles.pressed,
        ]}
      >
        <View accessibilityElementsHidden style={styles.accountMark}>
          <WrenIcon
            color={wrenColors.gold}
            name={accountType === "watch" ? "account" : "wallet"}
            size={18}
          />
        </View>
        <View style={styles.identity}>
          <Text accessibilityRole="header" style={styles.name}>
            {accountName}
          </Text>
          <Text style={styles.address}>
            {compactAddress(accountAddress, largeText)}
          </Text>
        </View>
      </Pressable>
      <View style={[styles.actions, largeText && styles.actionsLargeText]}>
        <Pressable
          accessibilityHint="Copies the complete account address"
          accessibilityLabel={
            addressCopied
              ? "Address copied"
              : `Copy account address ${accountAddress}`
          }
          accessibilityRole="button"
          onPress={onCopyAddress}
          style={({ pressed }) => [
            styles.iconAction,
            pressed && styles.pressed,
          ]}
        >
          <WrenIcon
            color={
              addressCopied ? wrenColors.success : wrenColors.textSecondary
            }
            name={addressCopied ? "verified" : "copy"}
            size={18}
          />
        </Pressable>
        <Pressable
          ref={networkLauncherRef}
          accessibilityHint="Choose which networks Wallet shows"
          accessibilityLabel={`Network scope, ${networkName}${networkScope === "home" ? ", Home network" : ""}`}
          accessibilityRole="button"
          onPress={onOpenNetwork}
          style={({ pressed }) => [
            styles.network,
            largeText && styles.networkLargeText,
            pressed && styles.pressed,
          ]}
        >
          <View
            accessibilityElementsHidden
            style={[styles.networkIndicator, { backgroundColor: networkColor }]}
          />
          <Text style={styles.networkName}>{networkName}</Text>
          <WrenIcon
            color={wrenColors.textMuted}
            name="chevron-down"
            size={14}
          />
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    alignItems: "center",
    flexDirection: "row",
    gap: wrenSpace[2],
    minHeight: 48,
  },
  rootLargeText: { alignItems: "stretch", flexDirection: "column" },
  account: {
    alignItems: "center",
    borderRadius: wrenRadii.control,
    flex: 1,
    flexDirection: "row",
    gap: wrenSpace[2],
    minHeight: 48,
    minWidth: 0,
    paddingRight: wrenSpace[2],
  },
  accountLargeText: { flex: 0, width: "100%" },
  accountMark: {
    alignItems: "center",
    backgroundColor: wrenColors.goldSoft,
    borderRadius: wrenRadii.sm,
    height: 32,
    justifyContent: "center",
    width: 32,
  },
  identity: { flex: 1, minWidth: 0 },
  name: {
    color: wrenColors.textPrimary,
    fontFamily: wrenFonts.uiSemibold,
    fontSize: 16,
    lineHeight: 21,
  },
  address: {
    ...wrenTextStyles.mono,
    color: wrenColors.textMuted,
  },
  actions: { alignItems: "center", flexDirection: "row", gap: wrenSpace[1] },
  actionsLargeText: { alignSelf: "stretch" },
  iconAction: {
    alignItems: "center",
    borderRadius: wrenRadii.control,
    justifyContent: "center",
    minHeight: 48,
    minWidth: 48,
  },
  network: {
    alignItems: "center",
    borderRadius: wrenRadii.control,
    flexDirection: "row",
    gap: wrenSpace[2],
    justifyContent: "center",
    maxWidth: 136,
    minHeight: 48,
    paddingHorizontal: wrenSpace[2],
  },
  networkLargeText: { flex: 1, maxWidth: undefined },
  networkIndicator: { borderRadius: 4, height: 8, width: 8 },
  networkName: {
    color: wrenColors.textSecondary,
    flexShrink: 1,
    fontFamily: wrenFonts.uiMedium,
    fontSize: 14,
    lineHeight: 19,
  },
  pressed: { backgroundColor: wrenColors.hover },
});
