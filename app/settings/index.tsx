import { useRouter } from "expo-router";
import { useSQLiteContext } from "expo-sqlite";
import { StyleSheet, Text, View } from "react-native";

import { useBalancePrivacyPresentation } from "../../src/components/assets/useBalancePrivacyPresentation";
import { WrenListRow } from "../../src/components/WrenListRow";
import { WrenScreen } from "../../src/components/WrenScreen";
import { useSingleNavigation } from "../../src/components/useSingleNavigation";
import { wrenColors, wrenSpace, wrenTextStyles } from "../../src/design/wren";

const EMPTY_SCOPES = Object.freeze([]);

export default function SettingsScreen() {
  const database = useSQLiteContext();
  const router = useRouter();
  const navigateOnce = useSingleNavigation();
  const privacy = useBalancePrivacyPresentation(database, EMPTY_SCOPES);
  const hidden = privacy.accountValuesHidden;
  return (
    <WrenScreen
      backLabel="Control"
      onBack={() =>
        router.canGoBack() ? router.back() : router.replace("/control")
      }
      subtitle="Local preferences for this device."
      title="Settings"
    >
      <View style={styles.section}>
        <Text accessibilityRole="header" style={styles.label}>
          Privacy
        </Text>
        <WrenListRow
          accessibilityHint="Changes the balance display across Wren on this device"
          accessibilityLabel={`Hide balances everywhere, ${hidden ? "on" : "off"}`}
          disabled={privacy.saving}
          onPress={() => void privacy.setGlobalHidden(!hidden)}
          showChevron={false}
          subtitle="Mask balances, values, and changes across Wren."
          title="Hide balances everywhere"
          trailing={<Text style={styles.value}>{hidden ? "On" : "Off"}</Text>}
        />
        {privacy.error ? (
          <Text accessibilityRole="alert" style={styles.error}>
            {privacy.error}
          </Text>
        ) : null}
      </View>
      <View style={styles.section}>
        <Text accessibilityRole="header" style={styles.label}>
          App
        </Text>
        <WrenListRow
          onPress={() => void navigateOnce("/settings/notifications")}
          subtitle="Choose local transaction status updates."
          title="Notifications"
        />
        <WrenListRow
          onPress={() => void navigateOnce("/settings/diagnostics")}
          subtitle="View local configuration facts."
          title="Diagnostics"
        />
        <WrenListRow
          onPress={() => void navigateOnce("/settings/about")}
          subtitle="Version and license information."
          title="About Wren"
        />
      </View>
    </WrenScreen>
  );
}

const styles = StyleSheet.create({
  section: { gap: wrenSpace[1] },
  label: { ...wrenTextStyles.small, color: wrenColors.textSecondary },
  value: { ...wrenTextStyles.small, color: wrenColors.textMuted },
  error: { ...wrenTextStyles.small, color: wrenColors.danger },
});
