import type { RefObject } from "react";
import {
  Animated,
  Image,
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
import { useWrenPressFeedback } from "../useWrenPressFeedback";

const wrenBirdArtwork = require("../../../assets/ui/wren-bird.png") as number;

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
  networkScope: "all" | string;
  onCopyAddress: () => void;
  onOpenAccount: () => void;
  onOpenNetwork: () => void;
}>) {
  const { fontScale } = useWindowDimensions();
  const largeText = fontScale >= 1.15;
  const networkPress = useWrenPressFeedback();
  return (
    <View style={[styles.root, largeText && styles.rootLargeText]}>
      <View style={styles.accountGroup}>
        <Pressable
          ref={accountLauncherRef}
          accessibilityHint="Choose the account Wallet uses"
          accessibilityLabel={`${accountName}, ${accountAddress}`}
          accessibilityRole="button"
          hitSlop={8}
          onPress={onOpenAccount}
          style={({ pressed }) => [
            styles.account,
            pressed && styles.flatPressed,
          ]}
        >
          <View accessibilityElementsHidden style={styles.accountMark}>
            <Image
              accessibilityIgnoresInvertColors
              resizeMode="contain"
              source={wrenBirdArtwork}
              style={styles.accountBird}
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
    height: 34,
    justifyContent: "center",
    width: 34,
  },
  accountBird: {
    height: 26,
    width: 26,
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
  },
  actions: { alignItems: "center", flexDirection: "row", flexShrink: 0 },
  actionsLargeText: { alignSelf: "stretch" },
  iconAction: {
    alignItems: "center",
    borderRadius: wrenRadii.control,
    justifyContent: "center",
    height: 32,
    width: 32,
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
  flatPressed: { backgroundColor: wrenColors.hover },
  networkPressed: {
    ...wrenPressedBevels.neutral,
    backgroundColor: wrenColors.active,
    elevation: 0,
  },
});
