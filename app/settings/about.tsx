import Constants from "expo-constants";
import { useRouter } from "expo-router";
import { StyleSheet, Text, View } from "react-native";

import { WrenScreen } from "../../src/components/WrenScreen";
import { wrenColors, wrenSpace, wrenTextStyles } from "../../src/design/wren";

export default function AboutWrenScreen() {
  const router = useRouter();
  return (
    <WrenScreen
      backLabel="Settings"
      onBack={() =>
        router.canGoBack() ? router.back() : router.replace("/settings")
      }
      subtitle="Standalone EVM wallet."
      title="About Wren"
    >
      <View style={styles.content}>
        <Text style={styles.name}>Wren</Text>
        <Text style={styles.value}>
          Version {Constants.expoConfig?.version ?? "Unavailable"}
        </Text>
        <Text style={styles.label}>GPL-3.0 license</Text>
      </View>
    </WrenScreen>
  );
}
const styles = StyleSheet.create({
  content: { gap: wrenSpace[2] },
  name: wrenTextStyles.heading,
  value: wrenTextStyles.body,
  label: { ...wrenTextStyles.small, color: wrenColors.textMuted },
});
