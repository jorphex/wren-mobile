import { useRouter } from "expo-router";
import { useRef, useState, type ComponentRef } from "react";
import { Pressable, StyleSheet, Text } from "react-native";

import { usePublicDatabase } from "../../src/components/PublicDatabaseProvider";
import { useBalancePrivacyPresentation } from "../../src/components/assets/useBalancePrivacyPresentation";
import { useRecentRecipientsPreference } from "../../src/components/recipients/useRecentRecipientsPreference";
import { WrenListSection } from "../../src/components/WrenLedger";
import { WrenListRow } from "../../src/components/WrenListRow";
import { WrenIcon } from "../../src/components/WrenIcon";
import { WrenReviewOverlay } from "../../src/components/WrenReviewOverlay";
import { WrenScreen } from "../../src/components/WrenScreen";
import { WrenSwitch } from "../../src/components/WrenSwitch";
import {
  externalServicePreferences,
  useExternalServices,
} from "../../src/components/useExternalServices";
import { useSingleNavigation } from "../../src/components/useSingleNavigation";
import { wrenColors, wrenSpace, wrenTextStyles } from "../../src/design/wren";

const EMPTY_SCOPES = Object.freeze([]);

export default function SettingsScreen() {
  const database = usePublicDatabase();
  const router = useRouter();
  const navigateOnce = useSingleNavigation();
  const privacy = useBalancePrivacyPresentation(database, EMPTY_SCOPES);
  const externalServices = useExternalServices();
  const services = externalServices.preferences;
  const savingServices = externalServices.phase === "saving";
  const recentRecipients = useRecentRecipientsPreference(database);
  const [
    recentRecipientDeletionReviewVisible,
    setRecentRecipientDeletionReviewVisible,
  ] = useState(false);
  const recentRecipientsLauncherRef =
    useRef<ComponentRef<typeof Pressable>>(null);
  const hidden = privacy.accountValuesHidden;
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
      title="Settings"
    >
      <WrenListSection title="Privacy">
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
        <WrenListRow
          showChevron={false}
          subtitle="Required when Wren opens or returns from the background."
          title="App lock"
          trailing={<Text style={styles.value}>On</Text>}
        />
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
        <Text accessibilityRole="header" style={styles.privacyGroupHeading}>
          External services
        </Text>
        {services ? (
          <>
            <WrenSwitch
              checked={services.enabled}
              disabled={savingServices}
              description="Pause optional requests. Configured RPCs and WalletConnect stay available."
              label="Allow external services"
              onCheckedChange={(enabled) =>
                externalServicePreferences.set("enabled", enabled)
              }
            />
            <WrenSwitch
              checked={services.prices}
              disabled={savingServices || !services.enabled}
              description="DefiLlama and GeckoTerminal. Pausing hides USD quotes."
              label="USD prices"
              onCheckedChange={(enabled) =>
                externalServicePreferences.set("prices", enabled)
              }
            />
            <WrenSwitch
              checked={services.earn}
              disabled={savingServices || !services.enabled}
              description="Yearn rates and vault data. Position reads and actions use your RPC."
              label="Yearn vault data"
              onCheckedChange={(enabled) =>
                externalServicePreferences.set("earn", enabled)
              }
            />
          </>
        ) : externalServices.phase === "read-error" ? (
          <WrenListRow
            onPress={() => void externalServicePreferences.load()}
            subtitle="External services are paused until settings load."
            title="Retry loading external service settings"
          />
        ) : (
          <WrenListRow showChevron={false} title="Checking settings…" />
        )}
        {externalServices.phase === "save-error" ? (
          <WrenListRow
            onPress={() => void externalServicePreferences.retrySave()}
            subtitle="Couldn’t save the change. Paused services stay off for this session."
            title="Retry saving external service settings"
          />
        ) : null}
      </WrenListSection>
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
      />
      <WrenListSection title="App">
        <WrenListRow
          accessibilityHint="Opens notification settings"
          leading={
            <WrenIcon
              color={wrenColors.textSecondary}
              name="notifications"
              size={19}
            />
          }
          onPress={() => void navigateOnce("/settings/notifications")}
          showChevron
          title="Notifications"
        />
        <WrenListRow
          accessibilityHint="Opens local diagnostics"
          leading={
            <WrenIcon
              color={wrenColors.textSecondary}
              name="activity"
              size={19}
            />
          }
          onPress={() => void navigateOnce("/settings/diagnostics")}
          showChevron
          title="Diagnostics"
        />
        <WrenListRow
          accessibilityHint="Opens settings data tools"
          leading={
            <WrenIcon
              color={wrenColors.textSecondary}
              name="control"
              size={19}
            />
          }
          onPress={() => void navigateOnce("/settings/data")}
          showChevron
          subtitle="Export or restore selected settings. Not a wallet backup."
          title="Data"
        />
      </WrenListSection>
    </WrenScreen>
  );
}

const styles = StyleSheet.create({
  privacyGroupHeading: {
    ...wrenTextStyles.caption,
    color: wrenColors.textSecondary,
    paddingHorizontal: wrenSpace[3],
    paddingVertical: wrenSpace[2],
  },
  value: { ...wrenTextStyles.small, color: wrenColors.textMuted },
  error: {
    ...wrenTextStyles.small,
    color: wrenColors.danger,
    paddingVertical: wrenSpace[2],
  },
});
