import Constants from "expo-constants";
import { useRouter } from "expo-router";
import { Linking, StyleSheet, View } from "react-native";

import WrenVaultModule from "../../modules/wren-vault";
import {
  WrenFactRow,
  WrenLedgerSection,
  WrenListSection,
} from "../../src/components/WrenLedger";
import { WrenIcon } from "../../src/components/WrenIcon";
import { WrenListRow } from "../../src/components/WrenListRow";
import { WrenScreen } from "../../src/components/WrenScreen";
import { useSingleAction } from "../../src/components/useSingleAction";
import { wrenColors, wrenSpace } from "../../src/design/wren";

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
        <WrenListSection title="Project">
          <WrenListRow
            accessibilityHint="Opens the Wren source repository in your browser"
            accessibilityRole="link"
            leading={
              <WrenIcon
                color={wrenColors.textSecondary}
                name="link"
                size={19}
              />
            }
            onPress={() => openSource.run(() => Linking.openURL(SOURCE_URL))}
            title="View source code"
          />
        </WrenListSection>
      </View>
    </WrenScreen>
  );
}

const styles = StyleSheet.create({
  content: { gap: wrenSpace[5] },
});
