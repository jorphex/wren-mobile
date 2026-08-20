import { useFocusEffect, useRouter } from "expo-router";
import { useSQLiteContext } from "expo-sqlite";
import { useCallback, useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import {
  listPendingVaultDeletions,
  type ManagedVault,
} from "../../src/adapters/sqlite/secretAccounts";
import { useAccountRegistry } from "../../src/application/useAccountRegistry";
import { WrenButton } from "../../src/components/WrenButton";
import { WrenIcon } from "../../src/components/WrenIcon";
import { WrenListRow } from "../../src/components/WrenListRow";
import { WrenScreen } from "../../src/components/WrenScreen";
import { WrenStateView } from "../../src/components/WrenStateView";
import { wrenColors, wrenSpace, wrenTextStyles } from "../../src/design/wren";
import type { Account } from "../../src/domain/account";

export default function AccountsScreen() {
  const database = useSQLiteContext();
  const router = useRouter();
  const registry = useAccountRegistry(database);
  const [pendingVaults, setPendingVaults] = useState<readonly ManagedVault[]>(
    [],
  );

  useFocusEffect(
    useCallback(() => {
      if (registry.phase !== "ready") return;
      let active = true;
      void listPendingVaultDeletions(database)
        .then((vaults) => {
          if (active) setPendingVaults(vaults);
        })
        .catch(() => {
          if (active) setPendingVaults([]);
        });
      return () => {
        active = false;
      };
    }, [database, registry.phase]),
  );

  const leaveAccounts = () => {
    if (router.canGoBack()) router.back();
    else router.replace("/control");
  };

  const accounts = registry.phase === "ready" ? registry.snapshot.accounts : [];
  const labels = accountLabels(accounts);

  return (
    <WrenScreen
      backLabel="Control"
      onBack={leaveAccounts}
      subtitle="Wallets and watch accounts."
      title="Accounts"
    >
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
                        name={account.type === "watch" ? "account" : "wallet"}
                        size={20}
                      />
                    }
                    {...(account.type === "watch"
                      ? {}
                      : {
                          onPress: () =>
                            router.push({
                              pathname: "/accounts/[id]",
                              params: { id: account.id },
                            }),
                        })}
                    showChevron={account.type !== "watch"}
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
            <WrenStateView
              kind="empty"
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
                      router.push({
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
          <WrenButton
            label="Add account"
            onPress={() => router.push("/accounts/add")}
          />
        </View>
      )}
    </WrenScreen>
  );
}

function accountLabels(
  accounts: readonly Account[],
): Readonly<Record<string, string>> {
  const totals = { local: 0, watch: 0 };
  for (const account of accounts) {
    totals[account.type === "watch" ? "watch" : "local"] += 1;
  }
  const positions = { local: 0, watch: 0 };
  const labels: Record<string, string> = Object.create(null) as Record<
    string,
    string
  >;
  for (const account of accounts) {
    const kind = account.type === "watch" ? "watch" : "local";
    positions[kind] += 1;
    const base = kind === "watch" ? "Watch account" : "Local wallet";
    labels[account.id] = totals[kind] > 1 ? `${base} ${positions[kind]}` : base;
  }
  return Object.freeze(labels);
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

function compactAddress(address: string): string {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

const styles = StyleSheet.create({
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
});
