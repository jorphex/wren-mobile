import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { useSQLiteContext } from "expo-sqlite";
import { useCallback, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import {
  listManagedVaultAccountSnapshots,
  listPendingVaultDeletions,
  type ManagedVaultAccountSnapshot,
  type ManagedVault,
} from "../../src/adapters/sqlite/secretAccounts";
import { useAccountRegistry } from "../../src/application/useAccountRegistry";
import { accountDisplayLabels } from "../../src/application/accountLabels";
import { useAccountProfiles } from "../../src/application/useAccountProfiles";
import { WrenButton } from "../../src/components/WrenButton";
import { WrenEmptyState } from "../../src/components/WrenEmptyState";
import { WrenIcon } from "../../src/components/WrenIcon";
import { WrenListRow } from "../../src/components/WrenListRow";
import { WrenScreen } from "../../src/components/WrenScreen";
import { WrenStateView } from "../../src/components/WrenStateView";
import { useSingleNavigation } from "../../src/components/useSingleNavigation";
import { wrenColors, wrenSpace, wrenTextStyles } from "../../src/design/wren";
import { compactAddress } from "../../src/design/addressPresentation";
import type { Account } from "../../src/domain/account";

export default function AccountsScreen() {
  const database = useSQLiteContext();
  const router = useRouter();
  const params = useLocalSearchParams<{ notice?: string | string[] }>();
  const notice =
    params.notice === "vault-deleted" ? "Vault deleted." : undefined;
  const navigateOnce = useSingleNavigation();
  const registry = useAccountRegistry(database);
  const profiles = useAccountProfiles(database);
  const [pendingVaults, setPendingVaults] = useState<readonly ManagedVault[]>(
    [],
  );
  const [emptySeedVaults, setEmptySeedVaults] = useState<
    readonly ManagedVaultAccountSnapshot[]
  >([]);
  const vaultPresentationGeneration = useRef(0);

  useFocusEffect(
    useCallback(() => {
      if (registry.phase !== "ready") return;
      let active = true;
      const request = ++vaultPresentationGeneration.current;
      const canPublish = () =>
        active && request === vaultPresentationGeneration.current;
      void listPendingVaultDeletions(database)
        .then((pending) => {
          if (canPublish()) setPendingVaults(pending);
        })
        .catch(() => {
          // Keep any prior deletion-retry evidence visible on a transient read
          // failure. An empty-vault presentation refresh must never mask it.
        });
      void listManagedVaultAccountSnapshots(database)
        .then((snapshots) => {
          if (!canPublish()) return;
          setEmptySeedVaults(
            snapshots.filter(
              (snapshot) =>
                snapshot.vault.type === "seed" &&
                snapshot.vault.deletionRequestedAt === null &&
                snapshot.accounts.length === 0,
            ),
          );
        })
        .catch(() => {
          if (canPublish()) setEmptySeedVaults([]);
        });
      return () => {
        active = false;
        vaultPresentationGeneration.current += 1;
      };
    }, [database, registry.phase]),
  );

  const leaveAccounts = () => {
    if (router.canGoBack()) router.back();
    else router.replace("/control");
  };

  const accounts = registry.phase === "ready" ? registry.snapshot.accounts : [];
  const labels = accountDisplayLabels(accounts, profiles);

  return (
    <WrenScreen
      backLabel="Control"
      onBack={leaveAccounts}
      subtitle="Wallets and watch accounts."
      title="Accounts"
    >
      {notice ? (
        <Text accessibilityLiveRegion="polite" style={styles.notice}>
          {notice}
        </Text>
      ) : null}
      {registry.phase === "loading" ? (
        <WrenStateView
          kind="loading"
          message="Reading saved accounts."
          title="Loading accounts…"
        />
      ) : registry.phase === "error" ? (
        <WrenStateView
          kind="error"
          message={registry.message}
          title="Accounts unavailable"
        />
      ) : (
        <View style={styles.content}>
          {accounts.length > 0 ? (
            <View style={styles.section}>
              <Text accessibilityRole="header" style={styles.sectionLabel}>
                Saved accounts
              </Text>
              <View>
                {accounts.map((account) => (
                  <WrenListRow
                    key={account.id}
                    accessibilityLabel={`${accountLabel(labels, account)}, ${account.address}${registry.snapshot.selected?.id === account.id ? ", selected" : ""}`}
                    divided={false}
                    leading={
                      <WrenIcon
                        color={wrenColors.gold}
                        name={account.type === "watch" ? "eye" : "wallet"}
                        size={20}
                      />
                    }
                    onPress={() =>
                      navigateOnce({
                        pathname: "/accounts/[id]",
                        params: { id: account.id },
                      })
                    }
                    showChevron
                    subtitle={compactAddress(account.address)}
                    title={accountLabel(labels, account)}
                    trailing={
                      registry.snapshot.selected?.id === account.id ? (
                        <Text style={styles.selected}>Selected</Text>
                      ) : undefined
                    }
                  />
                ))}
              </View>
            </View>
          ) : (
            <WrenEmptyState
              image={require("../../assets/ui/empty-accounts-v2.png") as number}
              message="Create a wallet, import one, or track an address."
              title="No accounts yet"
            />
          )}
          {pendingVaults.length > 0 ? (
            <View style={styles.section}>
              <Text accessibilityRole="header" style={styles.sectionLabel}>
                Deletion needs attention
              </Text>
              <Text accessibilityRole="alert" style={styles.pendingMessage}>
                Vault deletion was interrupted. Accounts in these vaults are
                already disabled. Retry to finish removal.
              </Text>
              <View>
                {pendingVaults.map((vault) => (
                  <WrenListRow
                    key={vault.vaultId}
                    accessibilityHint="Opens interrupted vault deletion"
                    accessibilityLabel={`${vault.type === "seed" ? "Recovery phrase vault" : "Private-key vault"}, deletion interrupted, accounts disabled`}
                    divided={false}
                    leading={
                      <WrenIcon
                        color={wrenColors.warning}
                        name="alert"
                        size={20}
                      />
                    }
                    onPress={() =>
                      navigateOnce({
                        pathname: "/vaults/[vaultId]",
                        params: { vaultId: vault.vaultId },
                      })
                    }
                    subtitle="Deletion interrupted · accounts disabled"
                    title={
                      vault.type === "seed"
                        ? "Recovery phrase vault"
                        : "Private-key vault"
                    }
                  />
                ))}
              </View>
            </View>
          ) : null}
          {emptySeedVaults.length > 0 ? (
            <View style={styles.section}>
              <Text accessibilityRole="header" style={styles.sectionLabel}>
                Recovery phrase vaults
              </Text>
              <Text style={styles.emptyVaultMessage}>
                These recovery phrase vaults do not currently have an account on
                this device.
              </Text>
              <View>
                {emptySeedVaults.map((snapshot) => (
                  <WrenListRow
                    key={snapshot.vault.vaultId}
                    accessibilityHint="Opens vault controls"
                    accessibilityLabel="Recovery phrase vault with no accounts on this device"
                    divided={false}
                    leading={
                      <WrenIcon
                        color={wrenColors.gold}
                        name="wallet"
                        size={20}
                      />
                    }
                    onPress={() =>
                      navigateOnce({
                        pathname: "/vaults/[vaultId]",
                        params: { vaultId: snapshot.vault.vaultId },
                      })
                    }
                    subtitle="No accounts on this device"
                    title="Recovery phrase vault"
                  />
                ))}
              </View>
            </View>
          ) : null}
          <WrenButton
            label="Add account"
            onPress={() => void navigateOnce("/accounts/add")}
          />
        </View>
      )}
    </WrenScreen>
  );
}

function accountLabel(
  labels: Readonly<Record<string, string>>,
  account: Account,
): string {
  return (
    labels[account.id] ??
    (account.type === "watch" ? "Watch account" : "Local wallet")
  );
}

const styles = StyleSheet.create({
  notice: { ...wrenTextStyles.small, color: wrenColors.success },
  content: { gap: wrenSpace[5] },
  section: { gap: wrenSpace[2] },
  sectionLabel: {
    ...wrenTextStyles.small,
    color: wrenColors.textSecondary,
  },
  selected: {
    ...wrenTextStyles.small,
    color: wrenColors.moss,
  },
  pendingMessage: {
    ...wrenTextStyles.small,
    color: wrenColors.warning,
  },
  emptyVaultMessage: {
    ...wrenTextStyles.small,
    color: wrenColors.textSecondary,
  },
});
