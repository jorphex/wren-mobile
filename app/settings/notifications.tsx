import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, Linking, StyleSheet, Text, View } from "react-native";

import { usePublicDatabase } from "../../src/components/PublicDatabaseProvider";
import { activityNotificationPreferences } from "../../src/components/activityNotificationPreferences";
import {
  anyActivityNotificationCategoryEnabled,
  type ActivityNotificationCategory,
  type ActivityNotificationPreferences,
} from "../../src/adapters/asyncStorage/notificationPreferences";
import {
  readTransactionNotificationPreference,
  setTransactionNotificationPreference,
} from "../../src/adapters/sqlite/transactionNotificationPreference";
import {
  readTransactionNotificationPermission,
  requestTransactionNotificationPermission,
  type TransactionNotificationPermissionOutcome,
} from "../../src/application/transactionNotificationRuntime.native";
import { WrenButton } from "../../src/components/WrenButton";
import { WrenListSection } from "../../src/components/WrenLedger";
import { WrenNotice } from "../../src/components/WrenNotice";
import { WrenScreen } from "../../src/components/WrenScreen";
import { WrenStateView } from "../../src/components/WrenStateView";
import { WrenSwitch } from "../../src/components/WrenSwitch";
import { useSingleAction } from "../../src/components/useSingleAction";
import { wrenColors, wrenSpace, wrenTextStyles } from "../../src/design/wren";
import type { TransactionNotificationPreference } from "../../src/domain/transactionNotificationPreference";

export default function NotificationSettingsScreen() {
  const database = usePublicDatabase();
  const router = useRouter();
  const openSettingsAction = useSingleAction();
  const [preference, setPreference] =
    useState<TransactionNotificationPreference>();
  const [activityPrefs, setActivityPrefs] =
    useState<ActivityNotificationPreferences>();
  const [loadError, setLoadError] = useState(false);
  const [saving, setSaving] = useState(false);
  const [permissionIssue, setPermissionIssue] =
    useState<Exclude<TransactionNotificationPermissionOutcome, "granted">>();
  const [mutationMessage, setMutationMessage] = useState<string>();
  const generation = useRef(0);

  const load = useCallback(async () => {
    const current = ++generation.current;
    try {
      const [nextTx, nextActivity] = await Promise.all([
        readTransactionNotificationPreference(database),
        activityNotificationPreferences.readPreferences(),
      ]);
      const anyEnabled =
        nextTx.preference === "on" ||
        anyActivityNotificationCategoryEnabled(nextActivity);
      const permission = anyEnabled
        ? await readTransactionNotificationPermission()
        : "granted";
      if (current !== generation.current) return;
      setPreference(nextTx.preference);
      setActivityPrefs(nextActivity);
      setLoadError(false);
      setPermissionIssue(permission === "granted" ? undefined : permission);
      setMutationMessage(undefined);
    } catch {
      if (current !== generation.current) return;
      setLoadError(true);
    }
  }, [database]);

  useFocusEffect(
    useCallback(() => {
      void load();
      return () => {
        generation.current += 1;
      };
    }, [load]),
  );

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (nextState) => {
      if (nextState === "active") void load();
    });
    return () => subscription.remove();
  }, [load]);

  const toggleSubmittedTransactions = useCallback(async () => {
    if (!preference || saving) return;
    const current = ++generation.current;
    setSaving(true);
    setPermissionIssue(undefined);
    setMutationMessage(undefined);
    try {
      const next = preference === "off" ? "on" : "off";
      if (next === "on") {
        const permission = await requestTransactionNotificationPermission();
        if (permission !== "granted") {
          if (current === generation.current) setPermissionIssue(permission);
          return;
        }
      }
      if (current !== generation.current) return;
      const persisted = await setTransactionNotificationPreference(
        database,
        next,
      );
      if (current === generation.current) {
        setPreference(persisted.preference);
        setMutationMessage(undefined);
      }
    } catch {
      if (current === generation.current) {
        setMutationMessage("That notification setting could not be saved.");
      }
    } finally {
      if (current === generation.current) setSaving(false);
    }
  }, [database, preference, saving]);

  const toggleActivityCategory = useCallback(
    async (category: ActivityNotificationCategory) => {
      if (!activityPrefs || saving) return;
      const current = ++generation.current;
      setSaving(true);
      setPermissionIssue(undefined);
      setMutationMessage(undefined);
      try {
        const next = !activityPrefs[category].enabled;
        if (next) {
          const permission = await requestTransactionNotificationPermission();
          if (permission !== "granted") {
            if (current === generation.current) setPermissionIssue(permission);
            return;
          }
        }
        if (current !== generation.current) return;
        const persisted = await activityNotificationPreferences.setCategory(
          category,
          next,
        );
        if (current === generation.current) {
          setActivityPrefs(persisted);
          setMutationMessage(undefined);
        }
      } catch {
        if (current === generation.current) {
          setMutationMessage("That notification setting could not be saved.");
        }
      } finally {
        if (current === generation.current) setSaving(false);
      }
    },
    [activityPrefs, saving],
  );

  const openSystemSettings = useCallback(() => {
    openSettingsAction.run(() => Linking.openSettings());
  }, [openSettingsAction]);

  const permissionMessage =
    permissionIssue === "declined"
      ? "Notifications remain off. Turn them on in system settings."
      : permissionIssue === "blocked"
        ? "Notifications are off in system settings."
        : permissionIssue === "unavailable"
          ? "System notifications are unavailable."
          : undefined;

  return (
    <WrenScreen
      backLabel="Settings"
      onBack={() =>
        router.canGoBack() ? router.back() : router.replace("/settings")
      }
      subtitle="Stored only on this device."
      title="Notifications"
    >
      {(preference === undefined || activityPrefs === undefined) &&
      !loadError ? (
        <WrenStateView
          kind="loading"
          message="Reading local notification settings."
          title="Loading notifications…"
        />
      ) : loadError ||
        preference === undefined ||
        activityPrefs === undefined ? (
        <WrenStateView
          actionLabel="Try again"
          kind="error"
          message="Notification settings could not be read."
          onAction={() => void load()}
          title="Notifications unavailable"
        />
      ) : (
        <View style={styles.section}>
          <WrenListSection
            footer={
              <Text style={styles.supportingCopy}>
                Best-effort local checks via your configured RPC. Alerts hide
                wallet details.
              </Text>
            }
            title="Local alerts"
          >
            <WrenSwitch
              accessibilityHint="Asks the device for permission when you turn this on."
              checked={preference === "on"}
              disabled={saving}
              description="Status updates for transactions sent from Wren."
              label="Submitted transactions"
              onCheckedChange={toggleSubmittedTransactions}
            />
            <WrenSwitch
              accessibilityHint="Asks the device for permission when you turn this on."
              checked={activityPrefs.incomingTransfers.enabled}
              disabled={saving}
              description="Alert when local accounts receive transfers."
              label="Incoming transfers"
              onCheckedChange={() =>
                void toggleActivityCategory("incomingTransfers")
              }
            />
            <WrenSwitch
              accessibilityHint="Asks the device for permission when you turn this on."
              checked={activityPrefs.externalActivity.enabled}
              disabled={saving}
              description="Alert when a local account acts outside Wren."
              label="External account activity"
              onCheckedChange={() =>
                void toggleActivityCategory("externalActivity")
              }
            />
            <WrenSwitch
              accessibilityHint="Asks the device for permission when you turn this on."
              checked={activityPrefs.watchAddresses.enabled}
              disabled={saving}
              description="Alert on activity for watch-only addresses."
              label="Watch addresses"
              onCheckedChange={() =>
                void toggleActivityCategory("watchAddresses")
              }
            />
          </WrenListSection>
          {permissionMessage ? (
            <WrenNotice
              message={permissionMessage}
              title="System permission required"
              tone="warning"
            />
          ) : null}
          {permissionIssue === "blocked" || permissionIssue === "declined" ? (
            <WrenButton
              label="Open system settings"
              onPress={openSystemSettings}
              variant="secondary"
            />
          ) : null}
          {mutationMessage ? (
            <WrenNotice
              message={mutationMessage}
              title="Setting was not saved"
              tone="danger"
            />
          ) : null}
        </View>
      )}
    </WrenScreen>
  );
}

const styles = StyleSheet.create({
  section: { gap: wrenSpace[3] },
  supportingCopy: {
    ...wrenTextStyles.small,
    color: wrenColors.textMuted,
  },
});
