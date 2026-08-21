import {
  useFocusEffect,
  useLocalSearchParams,
  useNavigation,
  useRouter,
} from "expo-router";
import { useSQLiteContext } from "expo-sqlite";
import * as Clipboard from "expo-clipboard";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AccessibilityInfo,
  Alert,
  AppState,
  StyleSheet,
  Text,
  View,
} from "react-native";

import { readAccountRegistry } from "../../src/application/accountRegistry";
import { notifyAccountProfilesChanged } from "../../src/application/accountProfileEvents";
import { canDeriveSeedAccounts } from "../../src/application/nativeSeedAccountDerivation";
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
import { useEip7702Awareness } from "../../src/application/useEip7702Awareness";
import {
  cancelProductionTransactionExecution,
  executeAndSubmitEip7702Revocation,
} from "../../src/application/transactionExecutionRuntime.native";
import { useVaultLifecycle } from "../../src/application/useVaultLifecycle";
import { WrenButton } from "../../src/components/WrenButton";
import { WrenEvidenceText } from "../../src/components/WrenEvidenceText";
import { WrenIcon } from "../../src/components/WrenIcon";
import { WrenInput } from "../../src/components/WrenInput";
import { WrenScreen } from "../../src/components/WrenScreen";
import { WrenStateView } from "../../src/components/WrenStateView";
import { useSingleAction } from "../../src/components/useSingleAction";
import { useSingleNavigation } from "../../src/components/useSingleNavigation";
import type { Account } from "../../src/domain/account";
import { MAX_ACCOUNT_LABEL_LENGTH } from "../../src/domain/accountProfile";
import {
  wrenColors,
  wrenFonts,
  wrenRadii,
  wrenSpace,
  wrenTextStyles,
} from "../../src/design/wren";

interface DetailState {
  readonly account: Account;
  readonly label: string | undefined;
  readonly vaultAccountCount: number | undefined;
}

export default function AccountDetailScreen() {
  const params = useLocalSearchParams<{
    added?: string | string[];
    id?: string | string[];
  }>();
  const accountId = useMemo(
    () => (typeof params.id === "string" ? params.id : undefined),
    [params.id],
  );
  const accountAdded = params.added === "1";
  const database = useSQLiteContext();
  const navigation = useNavigation();
  const router = useRouter();
  const removalAlert = useSingleAction();
  const delegationCopyAction = useSingleAction();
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
  const [renaming, setRenaming] = useState(false);
  const [savingLabel, setSavingLabel] = useState(false);
  const [addressCopied, setAddressCopied] = useState(false);
  const [delegateCopied, setDelegateCopied] = useState(false);
  const [error, setError] = useState<string>();
  const mounted = useRef(false);
  const generation = useRef(0);
  const allowNavigation = useRef(false);
  const copyGeneration = useRef(0);
  const copyFeedbackTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const awareness = useEip7702Awareness(database, detail?.account.id);
  const seedVaultId =
    detail?.account.type === "seed" ? detail.account.vaultId : undefined;
  const privateKeyVaultId =
    detail?.account.type === "private-key" ? detail.account.vaultId : undefined;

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
        setRenaming(false);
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
      setDelegateCopied(false);
      void load();
      return () => {
        mounted.current = false;
        generation.current += 1;
        copyGeneration.current += 1;
        setDelegateCopied(false);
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
      setRenaming(false);
      notifyAccountProfilesChanged();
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
      setDelegateCopied(false);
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

  const copyDelegate = () => {
    if (awareness.phase !== "ready") return;
    const observation = awareness.observation;
    if (observation.status === "none") return;
    delegationCopyAction.run(async () => {
      try {
        await Clipboard.setStringAsync(observation.delegate);
        if (!mounted.current) return;
        copyGeneration.current += 1;
        const current = copyGeneration.current;
        if (copyFeedbackTimer.current) clearTimeout(copyFeedbackTimer.current);
        setAddressCopied(false);
        setDelegateCopied(true);
        AccessibilityInfo.announceForAccessibility("Delegate address copied");
        copyFeedbackTimer.current = setTimeout(() => {
          if (copyGeneration.current === current) setDelegateCopied(false);
        }, 1_800);
      } catch {
        if (mounted.current) {
          AccessibilityInfo.announceForAccessibility(
            "Delegate address could not be copied",
          );
        }
      }
    });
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
      subtitle={
        detail
          ? accountTypeLabel(detail.account)
          : "Public account details and local controls."
      }
      title={
        detail ? detail.label || defaultAccountLabel(detail.account) : "Account"
      }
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
          {accountAdded ? (
            <Text accessibilityLiveRegion="polite" style={styles.success}>
              Account added
            </Text>
          ) : null}
          {error ? (
            <Text
              accessibilityLiveRegion="assertive"
              accessibilityRole="alert"
              style={styles.error}
            >
              {error}
            </Text>
          ) : null}
          <View style={styles.identity}>
            <View style={styles.identityHeading}>
              <View style={styles.identityMark}>
                <WrenIcon
                  color={wrenColors.gold}
                  name={detail.account.type === "watch" ? "eye" : "wallet"}
                  size={22}
                />
              </View>
              <View style={styles.identityCopy}>
                <Text style={styles.identityLabel}>
                  {detail.label || defaultAccountLabel(detail.account)}
                </Text>
                <Text style={styles.identityType}>
                  {accountTypeLabel(detail.account)}
                </Text>
              </View>
            </View>
            <Text selectable style={styles.identityAddress}>
              {detail.account.address}
            </Text>
            <View style={styles.identityActions}>
              <WrenButton
                accessibilityHint="Copies the full public address"
                disabled={busy}
                label={addressCopied ? "Copied" : "Copy address"}
                onPress={() => void copyAddress()}
                variant="secondary"
              />
              {!renaming ? (
                <WrenButton
                  disabled={busy}
                  label="Rename"
                  onPress={() => setRenaming(true)}
                  variant="secondary"
                />
              ) : null}
            </View>
            {renaming ? (
              <View style={styles.rename}>
                <WrenInput
                  autoCapitalize="words"
                  autoCorrect
                  editable={!busy && !savingLabel}
                  label="Account label"
                  maxLength={MAX_ACCOUNT_LABEL_LENGTH}
                  onChangeText={setLabelDraft}
                  placeholder={defaultAccountLabel(detail.account)}
                  value={labelDraft}
                />
                <View style={styles.renameActions}>
                  <WrenButton
                    busy={savingLabel}
                    busyLabel="Saving…"
                    disabled={
                      busy ||
                      labelDraft.trim().length === 0 ||
                      labelDraft.trim() === detail.label
                    }
                    label="Save label"
                    onPress={() => void saveLabel()}
                  />
                  <WrenButton
                    disabled={busy || savingLabel}
                    label="Cancel"
                    onPress={() => {
                      setLabelDraft(detail.label ?? "");
                      setRenaming(false);
                    }}
                    variant="secondary"
                  />
                </View>
              </View>
            ) : null}
          </View>
          <View style={styles.facts}>
            <Text accessibilityRole="header" style={styles.sectionLabel}>
              Account details
            </Text>
            {detail.account.type !== "watch" &&
            detail.account.derivationPath ? (
              <Fact
                label="Derivation path"
                value={detail.account.derivationPath}
                mono
              />
            ) : null}
          </View>
          <Eip7702AwarenessFacts
            account={detail.account}
            copied={delegateCopied}
            onBusyChange={setBusy}
            onCopyDelegate={copyDelegate}
            state={awareness}
          />
          {detail.account.type === "watch" ? (
            <View style={styles.section}>
              <Text accessibilityRole="header" style={styles.sectionLabel}>
                Signing
              </Text>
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
          {seedVaultId ? (
            <View style={styles.section}>
              <Text accessibilityRole="header" style={styles.sectionLabel}>
                Recovery phrase
              </Text>
              <SeedDerivationAction
                disabled={busy}
                onOpen={() =>
                  navigateOnce({
                    pathname: "/accounts/derive",
                    params: { vaultId: seedVaultId },
                  })
                }
              />
              <WrenButton
                accessibilityHint="Opens separate vault controls"
                disabled={busy}
                label="Vault settings"
                onPress={() => navigateOnce(`/vaults/${seedVaultId}`)}
                variant="secondary"
              />
            </View>
          ) : privateKeyVaultId ? (
            <View style={styles.section}>
              <Text accessibilityRole="header" style={styles.sectionLabel}>
                Private key
              </Text>
              <WrenButton
                accessibilityHint="Opens separate vault controls"
                disabled={busy}
                label="Vault settings"
                onPress={() => navigateOnce(`/vaults/${privateKeyVaultId}`)}
                variant="secondary"
              />
            </View>
          ) : null}
          <View style={styles.dangerZone}>
            <Text accessibilityRole="header" style={styles.dangerLabel}>
              Remove from Wren
            </Text>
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
          </View>
        </View>
      )}
    </WrenScreen>
  );
}

/** A watch-only detail must never start native secret reconciliation. */
function SeedDerivationAction({
  disabled,
  onOpen,
}: Readonly<{ disabled: boolean; onOpen: () => void }>) {
  const database = useSQLiteContext();
  const vaultLifecycle = useVaultLifecycle(database);
  if (
    vaultLifecycle.phase !== "ready" ||
    !vaultLifecycle.status.canStoreSecrets ||
    !canDeriveSeedAccounts(vaultLifecycle.status)
  ) {
    return null;
  }
  return (
    <WrenButton
      accessibilityHint="Choose another account number from this recovery phrase"
      disabled={disabled}
      label="Add another account"
      onPress={onOpen}
      variant="secondary"
    />
  );
}

function Eip7702AwarenessFacts({
  account,
  copied,
  onBusyChange,
  onCopyDelegate,
  state,
}: {
  readonly account: Account;
  readonly copied: boolean;
  readonly onBusyChange: (busy: boolean) => void;
  readonly onCopyDelegate: () => void;
  readonly state: ReturnType<typeof useEip7702Awareness>;
}) {
  if (state.phase !== "ready") {
    if (state.phase === "private") return null;
    return (
      <View style={[styles.awareness, styles.awarenessNeutral]}>
        <Text accessibilityRole="header" style={styles.sectionTitle}>
          EIP-7702 delegation
        </Text>
        <Text style={styles.note}>
          {state.phase === "loading"
            ? "Checking the selected Home network…"
            : "Delegation check unavailable. No delegation status is shown."}
        </Text>
      </View>
    );
  }

  const { observation } = state;
  if (observation.status === "none") {
    return (
      <View style={[styles.awareness, styles.awarenessNeutral]}>
        <Text accessibilityRole="header" style={styles.sectionTitle}>
          EIP-7702 delegation
        </Text>
        <Text style={styles.note}>No EIP-7702 delegation observed.</Text>
        <Fact label="Network" value={observation.chainName} />
        <WrenEvidenceText trust="configured-rpc">
          Configured RPC · eth_getCode
        </WrenEvidenceText>
      </View>
    );
  }

  const detail =
    observation.status === "nested"
      ? "The first delegate also has a delegation marker. Wren does not follow further delegations."
      : observation.status === "empty-delegate-code"
        ? "The configured RPC returned empty code for this delegate. This can also be a precompile."
        : "Calls to this account run the delegate's code in this account's context.";
  return (
    <View style={styles.awareness}>
      <Text accessibilityRole="header" style={styles.sectionTitle}>
        EIP-7702 delegation
      </Text>
      <View style={styles.awarenessAlert}>
        <WrenIcon
          accessibilityElementsHidden
          color={wrenColors.warning}
          name="alert"
          size={18}
        />
        <Text accessibilityRole="alert" style={styles.awarenessWarning}>
          Another contract&apos;s code runs when this account is used. Its
          address is shown below.
        </Text>
      </View>
      <Text style={styles.note}>{detail}</Text>
      <Fact label="Network" value={observation.chainName} />
      <View style={styles.fact}>
        <Text style={styles.label}>First delegate</Text>
        <Text selectable style={styles.mono}>
          {observation.delegate}
        </Text>
        <WrenButton
          accessibilityHint="Copies the full first delegate address"
          label={copied ? "Delegate address copied" : "Copy first delegate"}
          onPress={onCopyDelegate}
          variant="secondary"
        />
      </View>
      {account.type !== "watch" ? (
        <>
          <Text style={styles.signerWarning}>
            Delegated code can change how this account behaves. Review it before
            signing.
          </Text>
          <Eip7702RevocationAction
            accountId={account.id}
            address={account.address}
            onBusyChange={onBusyChange}
          />
        </>
      ) : null}
      <WrenEvidenceText trust="configured-rpc">
        Configured RPC · eth_getCode
      </WrenEvidenceText>
    </View>
  );
}

function Eip7702RevocationAction({
  accountId,
  address,
  onBusyChange,
}: {
  readonly accountId: string;
  readonly address: string;
  readonly onBusyChange: (busy: boolean) => void;
}) {
  const database = useSQLiteContext();
  const vault = useVaultLifecycle(database);
  const alert = useSingleAction();
  const [busy, setBusy] = useState(false);
  const active = useRef(false);
  const execution = useRef<AbortController | undefined>(undefined);
  const cancelSecureExecution = useCallback(() => {
    const activeExecution = execution.current;
    execution.current = undefined;
    activeExecution?.abort();
    if (activeExecution) {
      // Native review is a separate UI session. It must be invalidated with
      // its JavaScript owner whenever this route loses foreground authority.
      void cancelProductionTransactionExecution().catch(() => undefined);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      active.current = AppState.currentState === "active";
      const subscription = AppState.addEventListener("change", (state) => {
        active.current = state === "active";
        if (!active.current) {
          cancelSecureExecution();
          setBusy(false);
          onBusyChange(false);
          alert.release();
        }
      });
      return () => {
        active.current = false;
        cancelSecureExecution();
        subscription.remove();
        onBusyChange(false);
        setBusy(false);
        alert.release();
      };
    }, [alert, cancelSecureExecution, onBusyChange]),
  );

  useEffect(
    () => () => {
      cancelSecureExecution();
      alert.release();
    },
    [alert, cancelSecureExecution],
  );

  if (vault.phase !== "ready" || vault.status.canRevokeEip7702 !== true) {
    return null;
  }

  const run = async () => {
    if (busy || !active.current) return;
    const controller = new AbortController();
    execution.current = controller;
    setBusy(true);
    onBusyChange(true);
    try {
      const result = await executeAndSubmitEip7702Revocation(
        database,
        {
          accountId,
          address,
        },
        {
          signal: controller.signal,
        },
      );
      if (!active.current || controller.signal.aborted) return;
      const submitted = result.outcome === "submitted";
      Alert.alert(
        submitted ? "Removal submitted" : "Submission needs attention",
        submitted
          ? "Wren submitted the exact removal transaction. Delegation is cleared only after Activity confirms the receipt and an empty-code check."
          : "Review Activity before retrying. Wren will not create another signature automatically.",
      );
    } catch {
      if (active.current && !controller.signal.aborted) {
        Alert.alert(
          "Delegation not removed",
          "Wren could not complete the secure removal. Nothing new was signed automatically.",
        );
      }
    } finally {
      if (execution.current === controller) execution.current = undefined;
      if (active.current) {
        setBusy(false);
        onBusyChange(false);
      }
    }
  };

  return (
    <WrenButton
      accessibilityHint="Reviews and submits an exact zero-delegate self-revocation"
      busy={busy}
      busyLabel="Preparing secure review…"
      label="Remove delegation"
      onPress={() =>
        alert.run(() =>
          Alert.alert(
            "Remove this delegation?",
            "This signs two linked EIP-7702 signatures in one transaction. Network fees apply. A receipt alone does not prove the account code was cleared.",
            [
              { onPress: alert.release, style: "cancel", text: "Cancel" },
              {
                onPress: () => {
                  alert.release();
                  void run();
                },
                style: "destructive",
                text: "Review removal",
              },
            ],
            { onDismiss: alert.release },
          ),
        )
      }
      variant="danger"
    />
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

function defaultAccountLabel(account: Account): string {
  return account.type === "watch" ? "Watch account" : "Local wallet";
}

function accountTypeLabel(account: Account): string {
  return account.type === "watch"
    ? "Watch-only account"
    : account.type === "seed"
      ? "Recovery phrase account"
      : "Private-key account";
}

const styles = StyleSheet.create({
  content: { gap: wrenSpace[5] },
  awareness: {
    backgroundColor: wrenColors.warningSoft,
    borderColor: wrenColors.borderSubtle,
    borderWidth: 1,
    gap: wrenSpace[3],
    padding: wrenSpace[4],
  },
  awarenessNeutral: { backgroundColor: wrenColors.card },
  identity: {
    backgroundColor: wrenColors.card,
    borderColor: wrenColors.borderSubtle,
    borderRadius: wrenRadii.emphasized,
    borderWidth: StyleSheet.hairlineWidth,
    gap: wrenSpace[4],
    padding: wrenSpace[4],
  },
  identityHeading: {
    alignItems: "center",
    flexDirection: "row",
    gap: wrenSpace[3],
  },
  identityMark: {
    alignItems: "center",
    backgroundColor: wrenColors.goldSoft,
    borderRadius: wrenRadii.control,
    height: 42,
    justifyContent: "center",
    width: 42,
  },
  identityCopy: { flex: 1, gap: wrenSpace[1] },
  identityLabel: {
    ...wrenTextStyles.heading,
    fontFamily: wrenFonts.uiHeadingSemibold,
  },
  identityType: { ...wrenTextStyles.small, color: wrenColors.textMuted },
  identityAddress: {
    ...wrenTextStyles.mono,
    color: wrenColors.textPrimary,
  },
  identityActions: { flexDirection: "row", gap: wrenSpace[2] },
  rename: { gap: wrenSpace[3] },
  renameActions: { gap: wrenSpace[2] },
  facts: { gap: wrenSpace[3] },
  section: { gap: wrenSpace[3] },
  sectionLabel: {
    ...wrenTextStyles.small,
    color: wrenColors.textSecondary,
    fontFamily: wrenFonts.uiSemibold,
  },
  fact: {
    gap: wrenSpace[2],
  },
  label: { ...wrenTextStyles.small, color: wrenColors.textMuted },
  value: { ...wrenTextStyles.body, color: wrenColors.textPrimary },
  mono: { ...wrenTextStyles.mono, color: wrenColors.textPrimary },
  note: { ...wrenTextStyles.small, color: wrenColors.textSecondary },
  sectionTitle: { ...wrenTextStyles.small, color: wrenColors.textPrimary },
  awarenessAlert: {
    alignItems: "flex-start",
    flexDirection: "row",
    gap: wrenSpace[2],
  },
  awarenessWarning: {
    ...wrenTextStyles.small,
    color: wrenColors.warning,
    flex: 1,
  },
  signerWarning: { ...wrenTextStyles.small, color: wrenColors.warning },
  dangerZone: {
    borderTopColor: wrenColors.borderSubtle,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: wrenSpace[3],
    marginTop: wrenSpace[2],
    paddingTop: wrenSpace[5],
  },
  dangerLabel: {
    ...wrenTextStyles.small,
    color: wrenColors.danger,
    fontFamily: wrenFonts.uiSemibold,
  },
  error: { ...wrenTextStyles.small, color: wrenColors.danger },
  success: { ...wrenTextStyles.small, color: wrenColors.success },
});
