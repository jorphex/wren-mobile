import { useRouter } from "expo-router";
import { useSQLiteContext } from "expo-sqlite";
import { StyleSheet, Text, View } from "react-native";

import { useBalancePrivacyPresentation } from "../../src/components/assets/useBalancePrivacyPresentation";
import { useAppPrivacyCoverPreference } from "../../src/components/privacy/useAppPrivacyCoverPreference";
import { useRecentRecipientsPreference } from "../../src/components/recipients/useRecentRecipientsPreference";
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
  const privacyCover = useAppPrivacyCoverPreference(database);
  const recentRecipients = useRecentRecipientsPreference(database);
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
        <WrenListRow
          accessibilityHint="Hides Wren when the app becomes inactive and asks for device authentication before revealing it"
          accessibilityLabel={`Privacy cover, ${privacyCover.enabled ? "on" : "off"}`}
          disabled={privacyCover.saving || !privacyCover.loaded}
          onPress={() => void privacyCover.setEnabled(!privacyCover.enabled)}
          showChevron={false}
          subtitle="Hide app content when inactive and block screenshots while on."
          title="Privacy cover"
          trailing={
            <Text style={styles.value}>
              {privacyCover.loaded
                ? privacyCover.enabled
                  ? "On"
                  : "Off"
                : "Loading…"}
            </Text>
          }
        />
        {privacyCover.error ? (
          <Text accessibilityRole="alert" style={styles.error}>
            {privacyCover.error}
          </Text>
        ) : null}
        <WrenListRow
          accessibilityHint="Stores successful local send recipients on this device for the Send picker. Turning it off deletes them."
          accessibilityLabel={`Recent recipients in Send, ${recentRecipients.enabled ? "on" : "off"}`}
          disabled={recentRecipients.saving || !recentRecipients.loaded}
          onPress={() =>
            void recentRecipients.setEnabled(!recentRecipients.enabled)
          }
          showChevron={false}
          subtitle="Show successful local send recipients. Turning this off deletes them."
          title="Recent recipients"
          trailing={
            <Text style={styles.value}>
              {recentRecipients.loaded
                ? recentRecipients.enabled
                  ? "On"
                  : "Off"
                : "Loading…"}
            </Text>
          }
        />
        {recentRecipients.error ? (
          <Text accessibilityRole="alert" style={styles.error}>
            {recentRecipients.error}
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
