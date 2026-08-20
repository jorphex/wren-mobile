import { Tabs } from "expo-router";
import type { ColorValue } from "react-native";
import { Image, StyleSheet, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { WrenIcon, type WrenIconName } from "../../src/components/WrenIcon";
import {
  useWrenReducedMotion,
  wrenColors,
  wrenFonts,
  wrenTargets,
  wrenTextScale,
} from "../../src/design/wren";

const tabIcon = (name: WrenIconName) =>
  function TabIcon({ color, size }: { color: ColorValue; size: number }) {
    return <WrenIcon color={String(color)} name={name} size={size} />;
  };

export default function WalletTabsLayout() {
  const insets = useSafeAreaInsets();
  const { fontScale } = useWindowDimensions();
  const reduceMotion = useWrenReducedMotion();
  const largeText = fontScale >= wrenTextScale.extraLarge;

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        animation: reduceMotion ? "none" : "fade",
        sceneStyle: { backgroundColor: wrenColors.walletCanvas },
        tabBarActiveTintColor: wrenColors.gold,
        tabBarInactiveTintColor: wrenColors.textMuted,
        tabBarAllowFontScaling: true,
        tabBarBackground: TabBarBackground,
        tabBarIconStyle: styles.icon,
        tabBarItemStyle: [styles.item, largeText && styles.itemLarge],
        tabBarLabelStyle: {
          fontFamily: wrenFonts.uiMedium,
          fontSize: 12,
          lineHeight: 16,
        },
        tabBarStyle: {
          backgroundColor: "transparent",
          borderTopColor: "rgba(61, 73, 63, 0.42)",
          minHeight: largeText ? 72 + insets.bottom : 56,
          paddingBottom: largeText ? insets.bottom + 4 : 4,
          paddingTop: 4,
        },
      }}
    >
      <Tabs.Screen
        name="index"
        options={{ tabBarIcon: tabIcon("wallet"), title: "Wallet" }}
      />
      <Tabs.Screen
        name="activity"
        options={{ tabBarIcon: tabIcon("activity"), title: "Activity" }}
      />
      <Tabs.Screen
        name="control"
        options={{ tabBarIcon: tabIcon("settings"), title: "Control" }}
      />
    </Tabs>
  );
}

function TabBarBackground() {
  return (
    <View style={styles.background}>
      <Image
        accessibilityElementsHidden
        resizeMode="repeat"
        source={grainSource}
        style={styles.grain}
      />
    </View>
  );
}

const grainSource = require("../../assets/wren-grain.png") as number;

const styles = StyleSheet.create({
  background: {
    backgroundColor: "rgba(7, 9, 7, 0.96)",
    bottom: 0,
    left: 0,
    overflow: "hidden",
    position: "absolute",
    right: 0,
    top: 0,
  },
  grain: { height: "100%", opacity: 0.24, width: "100%" },
  icon: { marginTop: 1 },
  item: { minHeight: wrenTargets.action },
  itemLarge: { minHeight: 64 },
});
