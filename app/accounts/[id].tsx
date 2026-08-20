import {
  useFocusEffect,
  useLocalSearchParams,
  useNavigation,
  useRouter,
} from "expo-router";
import { useSQLiteContext } from "expo-sqlite";
import * as Clipboard from "expo-clipboard";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AccessibilityInfo, Alert, StyleSheet, Text, View } from "react-native";

import {
  notifyAccountRegistryChanged,
  readAccountRegistry,
} from "../../src/application/accountRegistry";
import {
  removeSeedChild,
  type AccountRemovalDependencies,
} from "../../src/application/accountRemoval";
import { createProductionAccountRemovalDependencies } from "../../src/application/accountRemovalRuntime.native";
import { readManagedVaultAccountSnapshot } from "../../src/adapters/sqlite/secretAccounts";
import {
  readAccountProfile,
  saveAccountLabel,
} from "../../src/adapters/sqlite/accountProfiles";
import { removeWatchAccount } from "../../src/application/watchAccountRemoval";
import { createWatchAccountRemovalDependencies } from "../../src/application/watchAccountRemovalRuntime.native";
import { WrenButton } from "../../src/components/WrenButton";
import { WrenInput } from "../../src/components/WrenInput";
import { WrenScreen } from "../../src/components/WrenScreen";
import { WrenStateView } from "../../src/components/WrenStateView";
import { useSingleAction } from "../../src/components/useSingleAction";
import { useSingleNavigation } from "../../src/components/useSingleNavigation";
import type { Account } from "../../src/domain/account";
import { MAX_ACCOUNT_LABEL_LENGTH } from "../../src/domain/accountProfile";
import { wrenColors, wrenSpace, wrenTextStyles } from "../../src/design/wren";

interface DetailState {
  readonly account: Account;
  readonly label: string | undefined;
  readonly vaultAccountCount: number | undefined;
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
  const removalAlert = useSingleAction();
  const navigateOnce = useSingleNavigation();
  const dependencies = useMemo<AccountRemovalDependencies>(
    () => createProductionAccountRemovalDependencies(database),
    [database],
  );
  const watchDependencies = useMemo(
    () => createWatchAccountRemovalDependencies(database),
    [database],
  );
  const [detail, setDetail] = useState<DetailState>();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [labelDraft, setLabelDraft] = useState("");
  const [savingLabel, setSavingLabel] = useState(false);
  const [addressCopied, setAddressCopied] = useState(false);
  const [error, setError] = useState<string>();
  const mounted = useRef(false);
  const generation = useRef(0);
  const allowNavigation = useRef(false);
  const copyGeneration = useRef(0);
  const copyFeedbackTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );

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
      if (!account) {
        if (mounted.current && requestGeneration === generation.current) {
          setDetail(undefined);
          setError("This account is not available.");
        }
        return;
      }
      const profile = await readAccountProfile(database, account.id);
      let vaultAccountCount: number | undefined;
      if (account.type !== "watch") {
        const vault = await readManagedVaultAccountSnapshot(
          database,
          account.vaultId,
        );
        if (!vault || vault.vault.deletionRequestedAt !== null) {
          throw new Error("account unavailable");
        }
        vaultAccountCount = vault.accounts.length;
      }
      if (mounted.current && requestGeneration === generation.current) {
        setDetail({ account, label: profile?.label, vaultAccountCount });
        setLabelDraft(profile?.label ?? "");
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
      setAddressCopied(false);
      void load();
      return () => {
        mounted.current = false;
        generation.current += 1;
        copyGeneration.current += 1;
        if (copyFeedbackTimer.current) {
          clearTimeout(copyFeedbackTimer.current);
          copyFeedbackTimer.current = undefined;
        }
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

  useEffect(
    () => () => {
      copyGeneration.current += 1;
      if (copyFeedbackTimer.current) {
        clearTimeout(copyFeedbackTimer.current);
      }
    },
    [],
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
      if (detail.account.type === "watch") {
        await removeWatchAccount(watchDependencies, detail.account);
      } else {
        await removeSeedChild(dependencies, detail.account);
      }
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

  const saveLabel = async () => {
    if (!detail || savingLabel || busy) return;
    setSavingLabel(true);
    setError(undefined);
    try {
      const profile = await saveAccountLabel(
        database,
        detail.account.id,
        labelDraft,
      );
      if (!mounted.current) return;
      setDetail({ ...detail, label: profile.label });
      setLabelDraft(profile.label);
      notifyAccountRegistryChanged();
    } catch {
      if (mounted.current) setError("Enter a valid account label.");
    } finally {
      if (mounted.current) setSavingLabel(false);
    }
  };

  const copyAddress = async () => {
    if (!detail) return;
    try {
      await Clipboard.setStringAsync(detail.account.address);
      if (!mounted.current) return;
      copyGeneration.current += 1;
      const current = copyGeneration.current;
      if (copyFeedbackTimer.current) clearTimeout(copyFeedbackTimer.current);
      setAddressCopied(true);
      AccessibilityInfo.announceForAccessibility("Address copied");
      copyFeedbackTimer.current = setTimeout(() => {
        if (copyGeneration.current === current) setAddressCopied(false);
      }, 1_800);
    } catch {
      if (mounted.current) {
        AccessibilityInfo.announceForAccessibility(
          "Address could not be copied",
        );
      }
    }
  };

  const confirmRemoval = () => {
    if (!detail || busy) return;
    removalAlert.run(() =>
      Alert.alert(
        detail.account.type === "watch"
          ? "Remove this Watch account?"
          : "Remove this account from Wren?",
        detail.account.type === "watch"
          ? "This removes only the tracked address and local label from this device. Blockchain funds remain on-chain."
          : "This removes the account from this device. It does not delete the vault or blockchain funds.",
        [
          { onPress: removalAlert.release, style: "cancel", text: "Cancel" },
          {
            onPress: () => {
              removalAlert.release();
              void remove();
            },
            style: "destructive",
            text: "Remove account",
          },
        ],
        { onDismiss: removalAlert.release },
      ),
    );
  };

  return (
    <WrenScreen
      backDisabled={busy}
      backLabel="Accounts"
      onBack={leave}
      subtitle="Public account details and local controls."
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
            <WrenInput
              autoCapitalize="words"
              autoCorrect
              editable={!busy && !savingLabel}
              label="Label"
              maxLength={MAX_ACCOUNT_LABEL_LENGTH}
              onChangeText={setLabelDraft}
              placeholder={
                detail.account.type === "watch"
                  ? "Watch account"
                  : "Local wallet"
              }
              value={labelDraft}
            />
            <WrenButton
              busy={savingLabel}
              busyLabel="Saving label…"
              disabled={
                busy ||
                labelDraft.trim().length === 0 ||
                labelDraft.trim() === detail.label
              }
              label="Save label"
              onPress={() => void saveLabel()}
              variant="secondary"
            />
            <View style={styles.fact}>
              <Text style={styles.label}>Address</Text>
              <Text selectable style={styles.mono}>
                {detail.account.address}
              </Text>
              <WrenButton
                accessibilityHint="Copies the full public address"
                disabled={busy}
                label={addressCopied ? "Address copied" : "Copy full address"}
                onPress={() => void copyAddress()}
                variant="secondary"
              />
            </View>
            <Fact
              label="Account type"
              value={
                detail.account.type === "watch"
                  ? "Watch account"
                  : detail.account.type === "seed"
                    ? "Recovery phrase account"
                    : "Imported private-key account"
              }
            />
            {detail.account.type !== "watch" &&
            detail.account.derivationPath ? (
              <Fact
                label="Derivation path"
                value={detail.account.derivationPath}
                mono
              />
            ) : null}
          </View>
          {detail.account.type === "watch" ? (
            <View style={styles.watchOnlyControls}>
              <Text style={styles.note}>
                {"Watch-only account. It can't sign or send."}
              </Text>
              <WrenButton
                accessibilityHint="Opens options to add an account you control"
                disabled={busy}
                label="Add an account you control"
                onPress={() => void navigateOnce("/accounts/add")}
                variant="secondary"
              />
            </View>
          ) : null}
          {detail.account.type === "watch" ||
          (detail.account.type === "seed" &&
            (detail.vaultAccountCount ?? 0) > 1) ? (
            <WrenButton
              accessibilityHint={
                detail.account.type === "watch"
                  ? "Stops tracking this public address"
                  : "Removes this account but keeps its recovery phrase vault"
              }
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
          {detail.account.type !== "watch" ? (
            <WrenButton
              accessibilityHint="Opens separate vault controls"
              disabled={busy}
              label="Vault settings"
              onPress={() => {
                if (detail.account.type === "watch") return;
                navigateOnce(`/vaults/${detail.account.vaultId}`);
              }}
              variant="secondary"
            />
          ) : null}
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
  watchOnlyControls: { gap: wrenSpace[3] },
  fact: {
    gap: wrenSpace[2],
  },
  label: { ...wrenTextStyles.small, color: wrenColors.textMuted },
  value: { ...wrenTextStyles.body, color: wrenColors.textPrimary },
  mono: { ...wrenTextStyles.mono, color: wrenColors.textPrimary },
  note: { ...wrenTextStyles.small, color: wrenColors.textSecondary },
  error: { ...wrenTextStyles.small, color: wrenColors.danger },
});
