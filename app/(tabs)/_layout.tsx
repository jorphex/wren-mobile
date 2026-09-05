import { Tabs } from "expo-router";
import type { ColorValue } from "react-native";
import { StyleSheet, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { WrenIcon, type WrenIconName } from "../../src/components/WrenIcon";
import {
  wrenColors,
  wrenFonts,
  wrenTargets,
  wrenTextScale,
} from "../../src/design/wren";

const tabIcon = (name: WrenIconName) =>
  function TabIcon({ color, size }: { color: ColorValue; size: number }) {
    return (
      <WrenIcon color={String(color)} name={name} size={Math.min(size, 18)} />
    );
  };

export default function WalletTabsLayout() {
  const insets = useSafeAreaInsets();
  const { fontScale } = useWindowDimensions();
  const largeText = fontScale >= wrenTextScale.extraLarge;
  const tabLabelLineHeight = Math.ceil(16 * Math.max(fontScale, 1));
  const tabBarContentHeight = Math.max(
    (largeText ? 64 : wrenTargets.action) + 8,
    36 + tabLabelLineHeight + 8,
  );
  const tabBarHeight = tabBarContentHeight + insets.bottom;

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        animation: "none",
        freezeOnBlur: false,
        sceneStyle: { backgroundColor: wrenColors.walletCanvas },
        tabBarActiveTintColor: wrenColors.gold,
        tabBarInactiveTintColor: wrenColors.textMuted,
        tabBarAllowFontScaling: true,
        tabBarBackground: TabBarBackground,
        tabBarHideOnKeyboard: true,
        tabBarIconStyle: styles.icon,
        tabBarItemStyle: [styles.item, largeText && styles.itemLarge],
        tabBarLabelStyle: {
          fontFamily: wrenFonts.monoMedium,
          fontSize: 10,
          letterSpacing: 1.2,
          lineHeight: 14,
        },
        tabBarStyle: {
          backgroundColor: "transparent",
          borderTopWidth: 0,
          height: tabBarHeight,
          paddingBottom: insets.bottom + 4,
          paddingTop: 4,
        },
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          tabBarAccessibilityLabel: "Wallet tab",
          tabBarIcon: tabIcon("wallet"),
          title: "WALLET",
        }}
      />
      <Tabs.Screen
        name="activity"
        options={{
          tabBarAccessibilityLabel: "Activity tab",
          tabBarIcon: tabIcon("clock"),
          title: "ACTIVITY",
        }}
      />
      <Tabs.Screen
        name="earn"
        options={{
          tabBarAccessibilityLabel: "Earn tab",
          tabBarIcon: tabIcon("sprout"),
          title: "EARN",
        }}
      />
      <Tabs.Screen
        name="control"
        options={{
          tabBarAccessibilityLabel: "Control tab",
          tabBarIcon: tabIcon("settings"),
          title: "CONTROL",
        }}
      />
    </Tabs>
  );
}

function TabBarBackground() {
  return <View style={styles.background} />;
}

const styles = StyleSheet.create({
  background: {
    backgroundColor: "rgba(7, 9, 7, 0.96)",
    borderTopColor: "rgba(61, 73, 63, 0.42)",
    borderTopWidth: StyleSheet.hairlineWidth,
    bottom: 0,
    left: 10,
    overflow: "hidden",
    position: "absolute",
    right: 10,
    top: 0,
  },
  icon: { marginTop: 1 },
  item: { minHeight: wrenTargets.action },
  itemLarge: { minHeight: 64 },
});
