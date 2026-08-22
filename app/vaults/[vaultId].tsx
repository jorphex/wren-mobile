import {
  useFocusEffect,
  useLocalSearchParams,
  useNavigation,
  useRouter,
} from "expo-router";
import { useSQLiteContext } from "expo-sqlite";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import {
  deleteManagedVault,
  type AccountRemovalDependencies,
} from "../../src/application/accountRemoval";
import { createProductionAccountRemovalDependencies } from "../../src/application/accountRemovalRuntime.native";
import { useVaultLifecycle } from "../../src/application/useVaultLifecycle";
import { canDeriveSeedAccounts } from "../../src/application/nativeSeedAccountDerivation";
import {
  revealPrivateKey,
  revealRecoveryPhrase,
} from "../../src/application/nativeSecretAccounts";
import {
  readManagedVaultAccountSnapshot,
  type ManagedVaultAccountSnapshot,
} from "../../src/adapters/sqlite/secretAccounts";
import { WrenButton } from "../../src/components/WrenButton";
import {
  WrenFactRow,
  WrenLedgerSection,
} from "../../src/components/WrenLedger";
import { WrenNotice } from "../../src/components/WrenNotice";
import { WrenScreen } from "../../src/components/WrenScreen";
import { WrenStateView } from "../../src/components/WrenStateView";
import { useSingleNavigation } from "../../src/components/useSingleNavigation";
import { wrenColors, wrenSpace, wrenTextStyles } from "../../src/design/wren";

const VAULT_ID = /^[0-9a-f]{32}$/;

export default function VaultSettingsScreen() {
  const params = useLocalSearchParams<{
    vaultId?: string | string[];
  }>();
  const vaultId = useMemo(
    () =>
      typeof params.vaultId === "string" && VAULT_ID.test(params.vaultId)
        ? params.vaultId
        : undefined,
    [params.vaultId],
  );
  const database = useSQLiteContext();
  const navigation = useNavigation();
  const router = useRouter();
  const navigateOnce = useSingleNavigation();
  const vaultLifecycle = useVaultLifecycle(database);
  const dependencies = useMemo<AccountRemovalDependencies>(
    () => createProductionAccountRemovalDependencies(database),
    [database],
  );
  const [snapshot, setSnapshot] = useState<ManagedVaultAccountSnapshot>();
  const [resolved, setResolved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string>();
  const mounted = useRef(false);
  const generation = useRef(0);
  const allowNavigation = useRef(false);

  const load = useCallback(async () => {
    const requestGeneration = ++generation.current;
    setResolved(false);
    setMessage(undefined);
    try {
      const next = vaultId
        ? await readManagedVaultAccountSnapshot(database, vaultId)
        : undefined;
      if (mounted.current && requestGeneration === generation.current) {
        setSnapshot(next);
        setResolved(true);
      }
    } catch {
      if (mounted.current && requestGeneration === generation.current) {
        setSnapshot(undefined);
        setResolved(true);
        setMessage("Vault details could not be loaded.");
      }
    }
  }, [database, vaultId]);

  useFocusEffect(
    useCallback(() => {
      mounted.current = true;
      void load();
      return () => {
        mounted.current = false;
        generation.current += 1;
      };
    }, [load]),
  );

  useEffect(
    () =>
      navigation.addListener("beforeRemove", (event) => {
        if (busy && !allowNavigation.current) event.preventDefault();
      }),
    [busy, navigation],
  );

  const leave = () => {
    if (router.canGoBack()) router.back();
    else router.replace("/accounts");
  };

  const runDeletion = async () => {
    if (!vaultId || busy) return;
    setBusy(true);
    setMessage(undefined);
    try {
      const result = await deleteManagedVault(dependencies, vaultId);
      if (!mounted.current) return;
      if (result.outcome === "deleted") {
        allowNavigation.current = true;
        router.replace({
          pathname: "/accounts",
          params: { notice: "vault-deleted" },
        });
        return;
      }
      if (result.deletionPending) {
        setMessage(
          "Vault deletion is still pending. Your accounts remain disabled.",
        );
      }
      await load();
    } catch {
      if (!mounted.current) return;
      await load();
      if (!mounted.current) return;
      setMessage("Could not finish vault deletion. Retry to continue.");
    } finally {
      if (mounted.current) setBusy(false);
    }
  };

  const reveal = async () => {
    if (!snapshot || !nativeAvailable || pending || busy) return;
    setBusy(true);
    setMessage(undefined);
    try {
      if (snapshot.vault.type === "seed") {
        await revealRecoveryPhrase(database, snapshot.vault.vaultId);
      } else {
        await revealPrivateKey(database, snapshot.vault.vaultId);
      }
    } catch {
      if (mounted.current) {
        setMessage("The protected secret view could not be opened. Try again.");
      }
    } finally {
      if (mounted.current) setBusy(false);
    }
  };

  const pending = snapshot?.vault.deletionRequestedAt !== null;
  const nativeAvailable =
    vaultLifecycle.phase === "ready"
      ? vaultLifecycle.status.canStoreSecrets
      : false;

  return (
    <WrenScreen
      backDisabled={busy}
      backLabel="Account"
      onBack={leave}
      subtitle="Protected secrets and deletion."
      title="Vault settings"
    >
      {!resolved ? (
        <WrenStateView
          kind="loading"
          message="Reading public vault details."
          title="Loading vault…"
        />
      ) : !snapshot ? (
        <WrenStateView
          actionLabel="Back to accounts"
          kind="error"
          message={message ?? "This vault is not available."}
          onAction={() => router.replace("/accounts")}
          title="Vault unavailable"
        />
      ) : (
        <View style={styles.content}>
          {pending ? (
            <WrenNotice
              message="Accounts in this vault are disabled. Retry to finish removing it."
              tone="warning"
              title="Vault deletion was interrupted"
            />
          ) : null}
          {message ? (
            <WrenNotice
              message={message}
              tone="danger"
              title="Vault action stopped"
            />
          ) : null}
          <WrenLedgerSection title="Vault details">
            <WrenFactRow
              label="Type"
              value={
                snapshot.vault.type === "seed"
                  ? "Recovery phrase"
                  : "Private key"
              }
            />
            <WrenFactRow
              divided={snapshot.accounts.length > 0}
              label="Accounts on this device"
              value={snapshot.accounts.length}
            />
            {snapshot.accounts.map((account, index) => (
              <WrenFactRow
                key={account.id}
                divided={index < snapshot.accounts.length - 1}
                label={`Account ${index + 1}`}
                value={account.address}
                valueRole="technical"
              />
            ))}
          </WrenLedgerSection>
          {!pending ? (
            <View style={styles.recoverySection}>
              <Text accessibilityRole="header" style={styles.sectionTitle}>
                Backup and recovery
              </Text>
              <Text style={styles.body}>
                The secret stays inside Wren’s protected native view and closes
                automatically when Wren leaves the foreground.
              </Text>
              <WrenButton
                accessibilityHint="Opens a protected, timed secret view after device authentication"
                busy={busy}
                busyLabel="Opening protected view…"
                disabled={!nativeAvailable}
                label={
                  snapshot.vault.type === "seed"
                    ? "View recovery phrase"
                    : "View private key"
                }
                onPress={() => void reveal()}
                variant="secondary"
              />
            </View>
          ) : null}
          {snapshot.vault.type === "seed" &&
          !pending &&
          nativeAvailable &&
          canDeriveSeedAccounts(vaultLifecycle.status) ? (
            <View style={styles.deriveSection}>
              <Text accessibilityRole="header" style={styles.sectionTitle}>
                Accounts
              </Text>
              <Text style={styles.body}>
                Add another account from this recovery phrase.
              </Text>
              <WrenButton
                accessibilityHint="Choose another account number from this recovery phrase"
                disabled={busy}
                label="Add another account"
                onPress={() =>
                  navigateOnce({
                    pathname: "/accounts/derive",
                    params: { vaultId: snapshot.vault.vaultId },
                  })
                }
                variant="secondary"
              />
            </View>
          ) : null}
          <View style={styles.dangerSection}>
            <Text accessibilityRole="header" style={styles.sectionTitle}>
              Permanently delete vault
            </Text>
            <Text style={styles.body}>
              This permanently deletes the vault and all accounts in it on this
              device. It does not delete blockchain funds or activity. Wren
              cannot recover the deleted secret.
            </Text>
            {vaultLifecycle.phase === "starting" ? (
              <WrenNotice
                message="Deletion stays disabled until this check finishes."
                tone="pending"
                title="Checking secure storage"
              />
            ) : vaultLifecycle.phase === "error" ? (
              <View style={styles.retry}>
                <WrenNotice
                  message="Deletion remains disabled."
                  tone="warning"
                  title="Secure storage status could not be checked"
                />
                <WrenButton
                  label="Try again"
                  onPress={vaultLifecycle.refresh}
                  variant="secondary"
                />
              </View>
            ) : !nativeAvailable ? (
              <WrenNotice
                message="This build or device has not passed the required checks."
                tone="warning"
                title="Vault deletion is not available right now"
              />
            ) : null}
            <WrenButton
              accessibilityHint={
                pending
                  ? "Opens the protected deletion review again"
                  : "Opens a protected irreversible deletion review"
              }
              busy={busy}
              busyLabel={pending ? "Retrying deletion…" : "Opening review…"}
              disabled={!nativeAvailable}
              label={pending ? "Retry deletion" : "Review vault deletion"}
              onPress={() => void runDeletion()}
              variant="danger"
            />
          </View>
        </View>
      )}
    </WrenScreen>
  );
}

const styles = StyleSheet.create({
  content: { gap: wrenSpace[5] },
  dangerSection: {
    borderTopColor: wrenColors.borderSubtle,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: wrenSpace[3],
    paddingTop: wrenSpace[5],
  },
  deriveSection: {
    borderTopColor: wrenColors.borderSubtle,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: wrenSpace[3],
    paddingTop: wrenSpace[5],
  },
  recoverySection: {
    borderTopColor: wrenColors.borderSubtle,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: wrenSpace[3],
    paddingTop: wrenSpace[5],
  },
  sectionTitle: { ...wrenTextStyles.body, color: wrenColors.textPrimary },
  body: { ...wrenTextStyles.body, color: wrenColors.textSecondary },
  retry: { gap: wrenSpace[2] },
});
