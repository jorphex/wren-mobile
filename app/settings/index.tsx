import { useRouter } from "expo-router";
import { useSQLiteContext } from "expo-sqlite";
import { useRef, useState, type ComponentRef } from "react";
import { Pressable, StyleSheet, Text } from "react-native";

import { useBalancePrivacyPresentation } from "../../src/components/assets/useBalancePrivacyPresentation";
import { useAppPrivacyCoverPreference } from "../../src/components/privacy/useAppPrivacyCoverPreference";
import { useRecentRecipientsPreference } from "../../src/components/recipients/useRecentRecipientsPreference";
import { WrenLedgerSection } from "../../src/components/WrenLedger";
import { WrenListRow } from "../../src/components/WrenListRow";
import { WrenReviewOverlay } from "../../src/components/WrenReviewOverlay";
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
  const [
    recentRecipientDeletionReviewVisible,
    setRecentRecipientDeletionReviewVisible,
  ] = useState(false);
  const recentRecipientsLauncherRef =
    useRef<ComponentRef<typeof Pressable>>(null);
  const hidden = privacy.accountValuesHidden;
  const privacyCoverAuthenticationNotChanged =
    privacyCover.error === "Authenticate to turn on privacy cover.";
  const setRecentRecipients = async (next: boolean) => {
    if (next) {
      await recentRecipients.setEnabled(true);
      return;
    }
    setRecentRecipientDeletionReviewVisible(true);
  };
  const deleteRecentRecipients = async () => {
    await recentRecipients.setEnabled(false);
    setRecentRecipientDeletionReviewVisible(false);
  };
  return (
    <WrenScreen
      backLabel="Control"
      onBack={() =>
        router.canGoBack() ? router.back() : router.replace("/control")
      }
      subtitle="Private, device-only preferences and app info."
      title="Settings"
    >
      <WrenLedgerSection title="Privacy">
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
            controlRef={recentRecipientsLauncherRef}
            disabled={recentRecipients.saving}
            description="Show successful local send recipients. Turning this off deletes them."
            label="Recent recipients"
            onCheckedChange={(next) => void setRecentRecipients(next)}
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
      </WrenLedgerSection>
      <WrenReviewOverlay
        cancelLabel="Keep recipients"
        confirmLabel="Delete recipients"
        consequence="This deletes every successful local send recipient stored on this device. It cannot be undone."
        kind="destructive"
        onCancel={() => setRecentRecipientDeletionReviewVisible(false)}
        onConfirm={() => void deleteRecentRecipients()}
        pending={recentRecipients.saving}
        pendingLabel="Deleting recipients…"
        restoreFocusRef={recentRecipientsLauncherRef}
        title="Delete recent recipients?"
        visible={recentRecipientDeletionReviewVisible}
      >
        <WrenLedgerSection title="Stored data">
          <WrenListRow
            showChevron={false}
            subtitle="Successful local send recipients only"
            title="Recent recipients"
            trailing={<Text style={styles.value}>Delete</Text>}
          />
        </WrenLedgerSection>
      </WrenReviewOverlay>
      <WrenLedgerSection title="App">
        <WrenListRow
          accessibilityHint="Opens notification settings"
          onPress={() => void navigateOnce("/settings/notifications")}
          showChevron
          subtitle="Choose local transaction status updates."
          title="Notifications"
        />
        <WrenListRow
          accessibilityHint="Opens local diagnostics"
          onPress={() => void navigateOnce("/settings/diagnostics")}
          showChevron
          subtitle="View local configuration facts."
          title="Diagnostics"
        />
        <WrenListRow
          accessibilityHint="Opens settings data tools"
          onPress={() => void navigateOnce("/settings/data")}
          showChevron
          subtitle="Export or restore selected settings. Not a wallet backup."
          title="Data"
        />
        <WrenListRow
          accessibilityHint="Opens version and license information"
          divided={false}
          onPress={() => void navigateOnce("/settings/about")}
          showChevron
          subtitle="Version and license information."
          title="About Wren"
        />
      </WrenLedgerSection>
    </WrenScreen>
  );
}

const styles = StyleSheet.create({
  value: { ...wrenTextStyles.small, color: wrenColors.textMuted },
  note: {
    ...wrenTextStyles.small,
    color: wrenColors.textMuted,
    paddingVertical: wrenSpace[2],
  },
  error: {
    ...wrenTextStyles.small,
    color: wrenColors.danger,
    paddingVertical: wrenSpace[2],
  },
});
