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
  wrenRadii,
  wrenSpace,
  wrenTextStyles,
} from "../../design/wren";
import { WrenIcon } from "../WrenIcon";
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
  const largeText = fontScale >= 1.15;
  const accountPress = useWrenPressFeedback();
  const copyPress = useWrenPressFeedback();
  const networkPress = useWrenPressFeedback();
  return (
    <View style={[styles.root, largeText && styles.rootLargeText]}>
      <View style={styles.accountGroup}>
        <AnimatedPressable
          ref={accountLauncherRef}
          accessibilityHint="Choose the account Wallet uses"
          accessibilityLabel={`${accountName}, ${accountAddress}`}
          accessibilityRole="button"
          onPress={onOpenAccount}
          onPressIn={accountPress.onPressIn}
          onPressOut={accountPress.onPressOut}
          style={[
            styles.account,
            accountPress.style,
            accountPress.pressed && styles.pressed,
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
            <Text
              accessibilityRole="header"
              numberOfLines={1}
              style={styles.name}
            >
              {accountName}
            </Text>
            <Text numberOfLines={1} style={styles.address}>
              {compactAddress(accountAddress)}
            </Text>
          </View>
        </AnimatedPressable>
        <AnimatedPressable
          accessibilityHint="Copies the complete account address"
          accessibilityLabel={
            addressCopied
              ? "Address copied"
              : `Copy account address ${accountAddress}`
          }
          accessibilityRole="button"
          onPress={onCopyAddress}
          onPressIn={copyPress.onPressIn}
          onPressOut={copyPress.onPressOut}
          style={[
            styles.iconAction,
            copyPress.style,
            copyPress.pressed && styles.pressed,
          ]}
        >
          <WrenIcon
            color={
              addressCopied ? wrenColors.success : wrenColors.textSecondary
            }
            name={addressCopied ? "check" : "copy"}
            size={16}
          />
        </AnimatedPressable>
      </View>
      <View style={[styles.actions, largeText && styles.actionsLargeText]}>
        <AnimatedPressable
          ref={networkLauncherRef}
          accessibilityHint="Choose which networks Wallet shows"
          accessibilityLabel={`Network scope, ${networkName}${networkScope === "home" ? ", Home network" : ""}`}
          accessibilityRole="button"
          onPress={onOpenNetwork}
          onPressIn={networkPress.onPressIn}
          onPressOut={networkPress.onPressOut}
          style={[
            styles.network,
            largeText && styles.networkLargeText,
            networkPress.style,
            networkPress.pressed && styles.pressed,
          ]}
        >
          <View
            accessibilityElementsHidden
            style={[styles.networkIndicator, { backgroundColor: networkColor }]}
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
  );
}

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

const styles = StyleSheet.create({
  root: {
    alignItems: "center",
    flexDirection: "row",
    gap: wrenSpace[1],
    minHeight: 48,
  },
  rootLargeText: { alignItems: "stretch", flexDirection: "column" },
  accountGroup: {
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
    gap: wrenSpace[1],
    minHeight: 48,
    minWidth: 0,
    paddingRight: wrenSpace[1],
  },
  accountMark: {
    alignItems: "center",
    backgroundColor: wrenColors.goldSoft,
    borderRadius: wrenRadii.sm,
    height: 28,
    justifyContent: "center",
    width: 28,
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
  actions: { alignItems: "center", flexDirection: "row", flexShrink: 0 },
  actionsLargeText: { alignSelf: "stretch" },
  iconAction: {
    alignItems: "center",
    borderRadius: wrenRadii.control,
    justifyContent: "center",
    height: 48,
    width: 48,
  },
  network: {
    alignItems: "center",
    borderRadius: wrenRadii.control,
    flexShrink: 0,
    flexDirection: "row",
    gap: wrenSpace[1],
    justifyContent: "center",
    maxWidth: 122,
    minHeight: 48,
    paddingHorizontal: wrenSpace[1],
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
