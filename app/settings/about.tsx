import Constants from "expo-constants";
import { useRouter } from "expo-router";
import { Linking, Pressable, StyleSheet, Text, View } from "react-native";

import WrenVaultModule from "../../modules/wren-vault";
import {
  WrenFactRow,
  WrenLedgerSection,
} from "../../src/components/WrenLedger";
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
          {WrenVaultModule.qualificationBuild === true ? (
            <WrenFactRow
              label="Channel"
              value="Qualification · test funds only"
            />
          ) : null}
        </WrenLedgerSection>
        <WrenLedgerSection title="Custody">
          <WrenFactRow label="Wallet data" value="Stored on this device" />
          <WrenFactRow
            label="Recovery"
            value="Your recovery phrase or private key"
          />
          <WrenFactRow label="Cloud account" value="None" />
        </WrenLedgerSection>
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
  link: { justifyContent: "center", minHeight: wrenTargets.action },
  linkPressed: { opacity: 0.68 },
  linkText: { ...wrenTextStyles.body, color: wrenColors.gold },
});
