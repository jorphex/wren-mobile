import { useRouter } from "expo-router";
import { useSQLiteContext } from "expo-sqlite";
import { StyleSheet, Text, View } from "react-native";

import { useBalancePrivacyPresentation } from "../../src/components/assets/useBalancePrivacyPresentation";
import { useAppPrivacyCoverPreference } from "../../src/components/privacy/useAppPrivacyCoverPreference";
import { useRecentRecipientsPreference } from "../../src/components/recipients/useRecentRecipientsPreference";
import { WrenListRow } from "../../src/components/WrenListRow";
import { WrenScreen } from "../../src/components/WrenScreen";
import { WrenSwitch } from "../../src/components/WrenSwitch";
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
  const privacyCoverAuthenticationNotChanged =
    privacyCover.error === "Authenticate to turn on privacy cover.";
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
        <WrenSwitch
          accessibilityHint="Changes the balance display across Wren on this device"
          checked={hidden}
          disabled={privacy.saving}
          description="Mask balances, values, and changes across Wren."
          label="Hide balances everywhere"
          onCheckedChange={privacy.setGlobalHidden}
        />
        {privacy.error ? (
          <Text accessibilityRole="alert" style={styles.error}>
            {privacy.error}
          </Text>
        ) : null}
        {privacyCover.loaded ? (
          <WrenSwitch
            accessibilityHint="Hides Wren when the app becomes inactive and asks for device authentication before revealing it"
            checked={privacyCover.enabled}
            disabled={privacyCover.saving}
            description="Hide app content when inactive and block screenshots while on."
            label="Privacy cover"
            onCheckedChange={privacyCover.setEnabled}
          />
        ) : (
          <WrenListRow
            showChevron={false}
            subtitle="Checking this device setting."
            title="Privacy cover"
            trailing={<Text style={styles.value}>Checking…</Text>}
          />
        )}
        {privacyCover.error ? (
          <Text
            {...(privacyCoverAuthenticationNotChanged
              ? { accessibilityLiveRegion: "polite" as const }
              : { accessibilityRole: "alert" as const })}
            style={
              privacyCoverAuthenticationNotChanged ? styles.note : styles.error
            }
          >
            {privacyCoverAuthenticationNotChanged
              ? "Privacy cover was not changed."
              : privacyCover.error}
          </Text>
        ) : null}
        {recentRecipients.loaded ? (
          <WrenSwitch
            accessibilityHint="Changes this device-only setting."
            checked={recentRecipients.enabled}
            disabled={recentRecipients.saving}
            description="Show successful local send recipients. Turning this off deletes them."
            label="Recent recipients"
            onCheckedChange={recentRecipients.setEnabled}
          />
        ) : (
          <WrenListRow
            showChevron={false}
            subtitle="Checking this device setting."
            title="Recent recipients"
            trailing={<Text style={styles.value}>Checking…</Text>}
          />
        )}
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
  note: { ...wrenTextStyles.small, color: wrenColors.textMuted },
  error: { ...wrenTextStyles.small, color: wrenColors.danger },
});
