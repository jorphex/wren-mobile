import Constants from "expo-constants";
import { useRouter } from "expo-router";
import { Linking, Pressable, StyleSheet, Text, View } from "react-native";

import WrenVaultModule from "../../modules/wren-vault";
import {
  WrenFactRow,
  WrenLedgerSection,
} from "../../src/components/WrenLedger";
import { WrenNotice } from "../../src/components/WrenNotice";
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
        <WrenLedgerSection title="Build">
          <WrenFactRow label="Product" value="Wren" />
          <WrenFactRow
            label="Version"
            value={Constants.expoConfig?.version ?? "Unavailable"}
          />
          <WrenFactRow label="License" value="GPL-3.0" />
        </WrenLedgerSection>
        {WrenVaultModule.qualificationBuild === true ? (
          <WrenNotice
            message="This build is for qualification. Use test funds only; they can be lost and have no value."
            title="Qualification build"
            tone="warning"
          />
        ) : null}
        <WrenNotice
          message="Wren stores wallet data on this device. It has no Wren account or cloud wallet backend."
          title="Local wallet data"
        />
        <WrenNotice
          message="Wren cannot recover a recovery phrase, private key, or funds. Never share them with anyone. No online support or security-report address is configured in this build."
          title="Security and support"
          tone="warning"
        />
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
  label: { ...wrenTextStyles.small, color: wrenColors.textMuted },
  link: { justifyContent: "center", minHeight: wrenTargets.action },
  linkPressed: { opacity: 0.68 },
  linkText: { ...wrenTextStyles.body, color: wrenColors.gold },
});
