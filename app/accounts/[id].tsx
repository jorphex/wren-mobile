import {
  useFocusEffect,
  useLocalSearchParams,
  useNavigation,
  useRouter,
} from "expo-router";
import { useSQLiteContext } from "expo-sqlite";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, StyleSheet, Text, View } from "react-native";

import { readAccountRegistry } from "../../src/application/accountRegistry";
import {
  removeSeedChild,
  type AccountRemovalDependencies,
} from "../../src/application/accountRemoval";
import { createProductionAccountRemovalDependencies } from "../../src/application/accountRemovalRuntime.native";
import { readManagedVaultAccountSnapshot } from "../../src/adapters/sqlite/secretAccounts";
import { WrenButton } from "../../src/components/WrenButton";
import { WrenScreen } from "../../src/components/WrenScreen";
import { WrenStateView } from "../../src/components/WrenStateView";
import type { SecretAccount } from "../../src/domain/account";
import { wrenColors, wrenSpace, wrenTextStyles } from "../../src/design/wren";

interface DetailState {
  readonly account: SecretAccount;
  readonly vaultAccountCount: number;
}

export default function AccountDetailScreen() {
  const params = useLocalSearchParams<{ id?: string | string[] }>();
  const accountId = useMemo(
    () => (typeof params.id === "string" ? params.id : undefined),
    [params.id],
  );
  const database = useSQLiteContext();
  const navigation = useNavigation();
  const router = useRouter();
  const dependencies = useMemo<AccountRemovalDependencies>(
    () => createProductionAccountRemovalDependencies(database),
    [database],
  );
  const [detail, setDetail] = useState<DetailState>();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const mounted = useRef(false);
  const generation = useRef(0);
  const allowNavigation = useRef(false);

  const load = useCallback(async () => {
    const requestGeneration = ++generation.current;
    setLoading(true);
    setError(undefined);
    try {
      if (!accountId) throw new Error("missing account");
      const registry = await readAccountRegistry(database);
      const account = registry.accounts.find(
        (candidate) => candidate.id === accountId,
      );
      if (!account || account.type === "watch") {
        if (mounted.current && requestGeneration === generation.current) {
          setDetail(undefined);
          setError("This local account is not available.");
        }
        return;
      }
      const vault = await readManagedVaultAccountSnapshot(
        database,
        account.vaultId,
      );
      if (!vault || vault.vault.deletionRequestedAt !== null) {
        throw new Error("account unavailable");
      }
      if (mounted.current && requestGeneration === generation.current) {
        setDetail({ account, vaultAccountCount: vault.accounts.length });
      }
    } catch {
      if (mounted.current && requestGeneration === generation.current) {
        setDetail(undefined);
        setError("Account details could not be loaded.");
      }
    } finally {
      if (mounted.current && requestGeneration === generation.current) {
        setLoading(false);
      }
    }
  }, [accountId, database]);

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

  const remove = async () => {
    if (!detail || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await removeSeedChild(dependencies, detail.account);
      if (!mounted.current) return;
      allowNavigation.current = true;
      router.replace("/accounts");
    } catch {
      if (mounted.current) {
        setError(
          "Account removal did not finish. If the account is still listed, try again.",
        );
      }
    } finally {
      if (mounted.current) setBusy(false);
    }
  };

  const confirmRemoval = () => {
    if (!detail || busy) return;
    Alert.alert(
      "Remove this account from Wren?",
      "This removes the account from this device. It does not delete the vault or blockchain funds.",
      [
        { style: "cancel", text: "Cancel" },
        {
          onPress: () => void remove(),
          style: "destructive",
          text: "Remove account",
        },
      ],
    );
  };

  return (
    <WrenScreen
      backDisabled={busy}
      backLabel="Accounts"
      onBack={leave}
      subtitle="Public account details and local wallet controls."
      title="Account"
    >
      {loading ? (
        <WrenStateView
          kind="loading"
          message="Reading account details."
          title="Loading account…"
        />
      ) : !detail ? (
        <WrenStateView
          actionLabel="Back to accounts"
          kind="error"
          message={error ?? "This account is not available."}
          onAction={() => router.replace("/accounts")}
          title="Account unavailable"
        />
      ) : (
        <View style={styles.content}>
          {error ? (
            <Text
              accessibilityLiveRegion="assertive"
              accessibilityRole="alert"
              style={styles.error}
            >
              {error}
            </Text>
          ) : null}
          <View style={styles.facts}>
            <Fact label="Address" value={detail.account.address} mono />
            <Fact
              label="Account type"
              value={
                detail.account.type === "seed"
                  ? "Recovery phrase account"
                  : "Imported private-key account"
              }
            />
            {detail.account.derivationPath ? (
              <Fact
                label="Derivation path"
                value={detail.account.derivationPath}
                mono
              />
            ) : null}
          </View>
          {detail.account.type === "seed" && detail.vaultAccountCount > 1 ? (
            <WrenButton
              accessibilityHint="Removes this account but keeps its recovery phrase vault"
              busy={busy}
              busyLabel="Removing account…"
              label="Remove account"
              onPress={confirmRemoval}
              variant="danger"
            />
          ) : (
            <Text style={styles.note}>
              This account cannot be removed on its own. Its secret belongs to
              the vault.
            </Text>
          )}
          <WrenButton
            accessibilityHint="Opens separate vault controls"
            disabled={busy}
            label="Vault settings"
            onPress={() => router.push(`/vaults/${detail.account.vaultId}`)}
            variant="secondary"
          />
        </View>
      )}
    </WrenScreen>
  );
}

function Fact({
  label,
  mono = false,
  value,
}: {
  readonly label: string;
  readonly mono?: boolean;
  readonly value: string;
}) {
  return (
    <View style={styles.fact}>
      <Text style={styles.label}>{label}</Text>
      <Text selectable style={mono ? styles.mono : styles.value}>
        {value}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  content: { gap: wrenSpace[5] },
  facts: { gap: wrenSpace[4] },
  fact: {
    gap: wrenSpace[2],
  },
  label: { ...wrenTextStyles.small, color: wrenColors.textMuted },
  value: { ...wrenTextStyles.body, color: wrenColors.textPrimary },
  mono: { ...wrenTextStyles.mono, color: wrenColors.textPrimary },
  note: { ...wrenTextStyles.small, color: wrenColors.textSecondary },
  error: { ...wrenTextStyles.small, color: wrenColors.danger },
});
