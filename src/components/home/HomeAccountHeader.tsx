import type { RefObject } from "react";
import {
  Animated,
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
  wrenPressedBevels,
  wrenRadii,
  wrenShadows,
  wrenSpace,
  wrenTactileBevels,
  wrenTextStyles,
} from "../../design/wren";
import { WrenIcon } from "../WrenIcon";
import { WrenMark } from "../WrenMark";
import { useWrenPressFeedback } from "../useWrenPressFeedback";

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
  onCopyAddress: () => void;
  onOpenAccount: () => void;
  onOpenNetwork: () => void;
}>) {
  const { fontScale } = useWindowDimensions();
  const largeText = fontScale >= 1.15;
  const networkPress = useWrenPressFeedback();
  return (
    <View style={[styles.root, largeText && styles.rootLargeText]}>
      <View style={styles.brandRow}>
        <View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={styles.brand}
        >
          <WrenMark size={30} />
          <Text style={styles.wordmark}>Wren</Text>
        </View>
        <View style={[styles.actions, largeText && styles.actionsLargeText]}>
          <AnimatedPressable
            ref={networkLauncherRef}
            accessibilityHint="Choose which networks Wallet shows"
            accessibilityLabel={`Network scope, ${networkName}`}
            accessibilityRole="button"
            hitSlop={6}
            onPress={onOpenNetwork}
            onPressIn={networkPress.onPressIn}
            onPressOut={networkPress.onPressOut}
            style={[
              styles.network,
              largeText && styles.networkLargeText,
              networkPress.style,
              networkPress.pressed && styles.networkPressed,
            ]}
          >
            <View
              accessibilityElementsHidden
              style={[
                styles.networkIndicator,
                { backgroundColor: networkColor },
              ]}
            />
            <Text numberOfLines={1} style={styles.networkName}>
              {networkName}
            </Text>
            <WrenIcon
              color={wrenColors.textMuted}
              name="chevron-down"
              size={14}
            />
          </AnimatedPressable>
        </View>
      </View>
      <View style={styles.accountGroup}>
        <Pressable
          ref={accountLauncherRef}
          accessibilityHint="Choose the account Wallet uses"
          accessibilityLabel={`${accountName}, ${accountType === "watch" ? "watch-only, " : ""}${accountAddress}`}
          accessibilityRole="button"
          hitSlop={8}
          onPress={onOpenAccount}
          style={({ pressed }) => [
            styles.account,
            pressed && styles.flatPressed,
          ]}
        >
          <View accessibilityElementsHidden style={styles.accountMark}>
            <WrenIcon
              color={wrenColors.gold}
              name={accountType === "watch" ? "account" : "wallet"}
              size={17}
            />
          </View>
          <View style={styles.identity}>
            <Text
              accessibilityRole="header"
              numberOfLines={1}
              style={styles.name}
            >
              {accountName}
            </Text>
            <Text numberOfLines={1} style={styles.address}>
              {accountType === "watch"
                ? `${compactAddress(accountAddress)} · Watch-only`
                : compactAddress(accountAddress)}
            </Text>
          </View>
          <WrenIcon
            color={wrenColors.textMuted}
            name="chevron-down"
            size={14}
          />
        </Pressable>
        <Pressable
          accessibilityHint="Copies the complete account address"
          accessibilityLabel={
            addressCopied
              ? "Address copied"
              : `Copy account address ${accountAddress}`
          }
          accessibilityRole="button"
          hitSlop={8}
          onPress={onCopyAddress}
          style={({ pressed }) => [
            styles.iconAction,
            pressed && styles.flatPressed,
          ]}
        >
          <WrenIcon
            color={
              addressCopied ? wrenColors.success : wrenColors.textSecondary
            }
            name={addressCopied ? "check" : "copy"}
            size={16}
          />
        </Pressable>
      </View>
    </View>
  );
}

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

const styles = StyleSheet.create({
  root: {
    alignItems: "stretch",
    flexDirection: "column",
    gap: wrenSpace[1],
  },
  rootLargeText: { alignItems: "stretch" },
  brandRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: wrenSpace[3],
    justifyContent: "space-between",
    minHeight: 40,
  },
  brand: { alignItems: "center", flexDirection: "row", gap: wrenSpace[1] },
  wordmark: {
    color: wrenColors.textPrimary,
    fontFamily: wrenFonts.uiHeadingBold,
    fontSize: 24,
    lineHeight: 30,
    letterSpacing: -0.7,
  },
  accountGroup: {
    alignSelf: "stretch",
    alignItems: "center",
    flex: 1,
    flexDirection: "row",
    minWidth: 0,
  },
  account: {
    alignItems: "center",
    borderRadius: wrenRadii.control,
    flex: 1,
    flexDirection: "row",
    gap: wrenSpace[2],
    minHeight: 44,
    minWidth: 0,
    paddingHorizontal: wrenSpace[1],
    paddingVertical: wrenSpace[1],
  },
  accountMark: {
    alignItems: "center",
    backgroundColor: wrenColors.goldSoft,
    borderRadius: wrenRadii.icon,
    height: 28,
    justifyContent: "center",
    width: 28,
  },
  identity: { flex: 1, minWidth: 0 },
  name: {
    ...wrenTextStyles.body,
    color: wrenColors.textPrimary,
    fontFamily: wrenFonts.uiSemibold,
  },
  address: {
    ...wrenTextStyles.mono,
    color: wrenColors.textMuted,
    fontSize: 12,
    lineHeight: 16,
  },
  actions: { alignItems: "center", flexDirection: "row", flexShrink: 0 },
  actionsLargeText: { alignSelf: "center", flex: 1, minWidth: 0 },
  iconAction: {
    alignItems: "center",
    borderRadius: wrenRadii.control,
    justifyContent: "center",
    height: 44,
    width: 44,
  },
  network: {
    ...wrenShadows.control,
    ...wrenTactileBevels.neutral,
    alignItems: "center",
    borderRadius: wrenRadii.control,
    flexShrink: 0,
    flexDirection: "row",
    gap: wrenSpace[1],
    justifyContent: "center",
    maxWidth: 148,
    minHeight: 40,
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
  flatPressed: { backgroundColor: wrenColors.hover },
  networkPressed: {
    ...wrenPressedBevels.neutral,
    backgroundColor: wrenColors.active,
    elevation: 0,
  },
});
