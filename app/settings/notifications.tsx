import { useFocusEffect, useRouter } from "expo-router";
import { useSQLiteContext } from "expo-sqlite";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, Linking, StyleSheet, View } from "react-native";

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
import { WrenNotice } from "../../src/components/WrenNotice";
import { WrenScreen } from "../../src/components/WrenScreen";
import { WrenStateView } from "../../src/components/WrenStateView";
import { WrenSwitch } from "../../src/components/WrenSwitch";
import { useSingleAction } from "../../src/components/useSingleAction";
import { wrenSpace } from "../../src/design/wren";
import type { TransactionNotificationPreference } from "../../src/domain/transactionNotificationPreference";

export default function NotificationSettingsScreen() {
  const database = useSQLiteContext();
  const router = useRouter();
  const openSettingsAction = useSingleAction();
  const [preference, setPreference] =
    useState<TransactionNotificationPreference>();
  const [loadError, setLoadError] = useState(false);
  const [saving, setSaving] = useState(false);
  const [permissionIssue, setPermissionIssue] =
    useState<Exclude<TransactionNotificationPermissionOutcome, "granted">>();
  const [mutationMessage, setMutationMessage] = useState<string>();
  const generation = useRef(0);
  const load = useCallback(async () => {
    const current = ++generation.current;
    try {
      const next = await readTransactionNotificationPreference(database);
      const permission =
        next.preference === "off"
          ? "granted"
          : await readTransactionNotificationPermission();
      if (current !== generation.current) return;
      setPreference(next.preference);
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
  const toggle = useCallback(async () => {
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
      {preference === undefined && !loadError ? (
        <WrenStateView
          kind="loading"
          message="Reading local notification settings."
          title="Loading notifications…"
        />
      ) : loadError ? (
        <WrenStateView
          actionLabel="Try again"
          kind="error"
          message="Notification settings could not be read."
          onAction={() => void load()}
          title="Notifications unavailable"
        />
      ) : (
        <View style={styles.section}>
          <WrenSwitch
            accessibilityHint="Asks the device for permission when you turn this on."
            checked={preference === "on"}
            disabled={saving}
            description="Get local status updates for submitted transactions."
            label="Transaction status updates"
            onCheckedChange={toggle}
          />
          <WrenNotice
            message="Local and best effort. Wren checks only while it can run in the background. Alerts contain no app, account, network, address, amount, calldata, or transaction hash, and use no sound or badge. Wren does not show a system alert while the app is open."
            title="Privacy-preserving status only"
          />
          <WrenNotice
            message="After you opt in, Wren can notify once for a confirmed receipt, failed receipt, observed reorganization, 24-hour pending transaction, or the 30-day stopped-monitoring outcome. Earlier outcomes are not replayed."
            title="Bounded local evidence"
          />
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
});
