import { useFocusEffect, useRouter } from "expo-router";
import { useSQLiteContext } from "expo-sqlite";
import { useCallback, useRef, useState } from "react";
import { Linking, StyleSheet, Text, View } from "react-native";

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
import { WrenListRow } from "../../src/components/WrenListRow";
import { WrenScreen } from "../../src/components/WrenScreen";
import { WrenStateView } from "../../src/components/WrenStateView";
import { useSingleAction } from "../../src/components/useSingleAction";
import { wrenColors, wrenSpace, wrenTextStyles } from "../../src/design/wren";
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
      ? "Notifications were not enabled."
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
          <WrenListRow
            accessibilityLabel={`Transaction status updates, ${preference === "on" ? "on" : "off"}`}
            disabled={saving}
            onPress={() => void toggle()}
            showChevron={false}
            subtitle="Get local status updates for submitted transactions."
            title="Transaction status updates"
            trailing={
              <Text style={styles.value}>
                {preference === "on" ? "On" : "Off"}
              </Text>
            }
          />
          <Text style={styles.note}>
            Local and best effort. Wren checks only while it can run in the
            background. No addresses, amounts, or hashes appear in alerts.
          </Text>
          {permissionMessage ? (
            <Text accessibilityRole="alert" style={styles.error}>
              {permissionMessage}
            </Text>
          ) : null}
          {permissionIssue === "blocked" ? (
            <WrenButton
              label="Open system settings"
              onPress={openSystemSettings}
              variant="secondary"
            />
          ) : null}
          {mutationMessage ? (
            <Text accessibilityRole="alert" style={styles.error}>
              {mutationMessage}
            </Text>
          ) : null}
        </View>
      )}
    </WrenScreen>
  );
}
const styles = StyleSheet.create({
  section: { gap: wrenSpace[3] },
  value: { ...wrenTextStyles.small, color: wrenColors.textMuted },
  note: { ...wrenTextStyles.small, color: wrenColors.textMuted },
  error: { ...wrenTextStyles.small, color: wrenColors.danger },
});
