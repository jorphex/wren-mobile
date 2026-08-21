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
        <View style={styles.section}>
          <Text style={styles.name}>Wren</Text>
          <Text style={styles.value}>
            Version {Constants.expoConfig?.version ?? "Unavailable"}
          </Text>
          <Text style={styles.label}>GPL-3.0 license</Text>
        </View>
        <View style={styles.section}>
          <Text accessibilityRole="header" style={styles.heading}>
            Privacy
          </Text>
          <Text style={styles.body}>
            Wren stores wallet data on this device. This build has no Wren
            account or cloud wallet backend.
          </Text>
          <Text style={styles.body}>
            Your configured RPC providers and connected apps may receive the
            requests needed to provide their services.
          </Text>
        </View>
        <View style={styles.section}>
          <Text accessibilityRole="header" style={styles.heading}>
            Security
          </Text>
          <Text style={styles.body}>
            Wren cannot recover a recovery phrase, private key, or funds. Never
            share them with anyone.
          </Text>
          <Text style={styles.body}>
            No online support or security-report address is configured in this
            build. Review and copy Diagnostics, then use a trusted project
            channel you independently verify.
          </Text>
        </View>
        <Text style={styles.label}>
          Third-party services and open-source licenses are governed by their
          own terms and licenses.
        </Text>
      </View>
    </WrenScreen>
  );
}

const styles = StyleSheet.create({
  content: { gap: wrenSpace[5] },
  section: { gap: wrenSpace[2] },
  name: wrenTextStyles.heading,
  value: wrenTextStyles.body,
  heading: { ...wrenTextStyles.small, color: wrenColors.textSecondary },
  body: { ...wrenTextStyles.body, color: wrenColors.textTertiary },
  label: { ...wrenTextStyles.small, color: wrenColors.textMuted },
});
