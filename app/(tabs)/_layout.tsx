import { Tabs } from "expo-router";
import type { ColorValue } from "react-native";
import { StyleSheet, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { WrenIcon, type WrenIconName } from "../../src/components/WrenIcon";
import { WrenBackground } from "../../src/components/WrenBackground";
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
    <WrenBackground>
      <Tabs
        screenOptions={{
          headerShown: false,
          animation: "none",
          freezeOnBlur: false,
          sceneStyle: { backgroundColor: "transparent" },
          tabBarActiveTintColor: wrenColors.gold,
          tabBarInactiveTintColor: wrenColors.textMuted,
          tabBarAllowFontScaling: true,
          tabBarBackground: TabBarBackground,
          tabBarHideOnKeyboard: true,
          tabBarIconStyle: styles.icon,
          tabBarItemStyle: [styles.item, largeText && styles.itemLarge],
          tabBarLabelStyle: {
            fontFamily: wrenFonts.uiSemibold,
            fontSize: 12,
            letterSpacing: 0,
            lineHeight: 16,
          },
          tabBarStyle: {
            backgroundColor: "transparent",
            borderTopWidth: 0,
            elevation: 0,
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
            title: "Wallet",
          }}
        />
        <Tabs.Screen
          name="activity"
          options={{
            tabBarAccessibilityLabel: "Activity tab",
            tabBarIcon: tabIcon("clock"),
            title: "Activity",
          }}
        />
        <Tabs.Screen
          name="earn"
          options={{
            tabBarAccessibilityLabel: "Earn tab",
            tabBarIcon: tabIcon("sprout"),
            title: "Earn",
          }}
        />
        <Tabs.Screen
          name="control"
          options={{
            tabBarAccessibilityLabel: "Control tab",
            tabBarIcon: tabIcon("settings"),
            title: "Control",
          }}
        />
      </Tabs>
    </WrenBackground>
  );
}

function TabBarBackground() {
  return <View style={styles.background} />;
}

const styles = StyleSheet.create({
  background: {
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
