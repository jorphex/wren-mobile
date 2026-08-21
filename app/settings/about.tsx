import Constants from "expo-constants";
import { useRouter } from "expo-router";
import { Linking, Pressable, StyleSheet, Text, View } from "react-native";

import { WrenScreen } from "../../src/components/WrenScreen";
import { useSingleAction } from "../../src/components/useSingleAction";
import {
  wrenColors,
  wrenSpace,
  wrenTargets,
  wrenTextStyles,
} from "../../src/design/wren";

// Matches the repository URL declared by the Rust workspace and native module.
const SOURCE_URL = "https://github.com/jorphex/wren-mobile";

export default function AboutWrenScreen() {
  const router = useRouter();
  const openSource = useSingleAction();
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
            Qualification build
          </Text>
          <Text style={styles.body}>
            This build is for qualification. Use test funds only; they can be
            lost and have no value.
          </Text>
          <Text style={styles.body}>
            Wren stores wallet data on this device. This build has no Wren
            account or cloud wallet backend.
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
        <Pressable
          accessibilityHint="Opens the Wren source repository in your browser"
          accessibilityRole="link"
          onPress={() => openSource.run(() => Linking.openURL(SOURCE_URL))}
          style={({ pressed }) => [styles.link, pressed && styles.linkPressed]}
        >
          <Text style={styles.linkText}>View source code</Text>
        </Pressable>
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
  link: { justifyContent: "center", minHeight: wrenTargets.action },
  linkPressed: { opacity: 0.68 },
  linkText: { ...wrenTextStyles.body, color: wrenColors.gold },
});
