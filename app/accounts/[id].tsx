import {
  useFocusEffect,
  useLocalSearchParams,
  useNavigation,
  useRouter,
} from "expo-router";
import { useSQLiteContext } from "expo-sqlite";
import * as Clipboard from "expo-clipboard";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentRef,
  type PropsWithChildren,
} from "react";
import {
  AccessibilityInfo,
  AppState,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";

import {
  AccountSelectionSettlementPendingError,
  readAccountRegistry,
  selectCurrentAccount,
} from "../../src/application/accountRegistry";
import { notifyAccountProfilesChanged } from "../../src/application/accountProfileEvents";
import { createDeferredAccountRegistryNotification } from "../../src/application/accountRegistryEvents";
import { canDeriveSeedAccounts } from "../../src/application/nativeSeedAccountDerivation";
import { nativeAuthorityCoordinator } from "../../src/application/nativeSecretAccounts";
import { PendingAccountActivationRequiredError } from "../../src/application/pendingAccountActivation";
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
import { WrenActionShelf } from "../../src/components/WrenActionShelf";
import { WrenButton } from "../../src/components/WrenButton";
import { WrenEvidenceText } from "../../src/components/WrenEvidenceText";
import { WrenIcon } from "../../src/components/WrenIcon";
import { WrenInput } from "../../src/components/WrenInput";
import { WrenListRow } from "../../src/components/WrenListRow";
import {
  WrenFactRow,
  WrenFormSection,
  WrenLedgerSection,
} from "../../src/components/WrenLedger";
import { WrenNotice } from "../../src/components/WrenNotice";
import { WrenReviewOverlay } from "../../src/components/WrenReviewOverlay";
import { WrenScreen } from "../../src/components/WrenScreen";
import {
  WrenFilmFrame,
  WrenSunkenWell,
} from "../../src/components/WrenSurface";
import { WrenStateView } from "../../src/components/WrenStateView";
import { useSingleAction } from "../../src/components/useSingleAction";
import { useSingleNavigation } from "../../src/components/useSingleNavigation";
import { useWalletConnectContext } from "../../src/components/walletConnect/WalletConnectProvider";
import type { Account } from "../../src/domain/account";
import { MAX_ACCOUNT_LABEL_LENGTH } from "../../src/domain/accountProfile";
import { compactAddress } from "../../src/design/addressPresentation";
import {
  wrenColors,
  wrenMotion,
  wrenSpace,
  wrenTargets,
  wrenTextStyles,
} from "../../src/design/wren";

interface DetailState {
  readonly account: Account;
  readonly label: string | undefined;
  readonly selected: boolean;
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
  const { controller: walletConnect } = useWalletConnectContext();
  const delegationCopyAction = useSingleAction();
  const navigateOnce = useSingleNavigation();
  const registryNotification = useMemo(
    () => createDeferredAccountRegistryNotification(),
    [],
  );
  const dependencies = useMemo<AccountRemovalDependencies>(() => {
    const production = createProductionAccountRemovalDependencies(database);
    return Object.freeze({
      ...production,
      notifyCommitted: registryNotification.defer,
    });
  }, [database, registryNotification]);
  const watchDependencies = useMemo(() => {
    const production = createWatchAccountRemovalDependencies(database);
    return Object.freeze({
      ...production,
      notifyCommitted: registryNotification.defer,
    });
  }, [database, registryNotification]);
  const [detail, setDetail] = useState<DetailState>();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [selectionSettlementPending, setSelectionSettlementPending] =
    useState(false);
  const [labelDraft, setLabelDraft] = useState("");
  const [renaming, setRenaming] = useState(false);
  const [savingLabel, setSavingLabel] = useState(false);
  const [addressCopied, setAddressCopied] = useState(false);
  const [delegateCopied, setDelegateCopied] = useState(false);
  const [removalReviewVisible, setRemovalReviewVisible] = useState(false);
  const [error, setError] = useState<string>();
  const mounted = useRef(false);
  const generation = useRef(0);
  const loadedAccountId = useRef<string | undefined>(undefined);
  const allowNavigation = useRef(false);
  const copyGeneration = useRef(0);
  const copyFeedbackTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const removalLauncherRef = useRef<ComponentRef<typeof WrenButton>>(null);
  const publishRegistryAfterInteractions = useCallback(() => {
    requestIdleCallback(registryNotification.flush, {
      timeout: wrenMotion.slow,
    });
  }, [registryNotification]);
  const publishRegistryAfterNavigation = useCallback(() => {
    setTimeout(() => {
      requestIdleCallback(registryNotification.flush, {
        timeout: wrenMotion.slow,
      });
    }, wrenMotion.page);
  }, [registryNotification]);
  const awareness = useEip7702Awareness(database, detail?.account.id);
  const seedVaultId =
    detail?.account.type === "seed" ? detail.account.vaultId : undefined;
  const privateKeyVaultId =
    detail?.account.type === "private-key" ? detail.account.vaultId : undefined;

  const load = useCallback(async () => {
    const requestGeneration = ++generation.current;
    const identityChanged = loadedAccountId.current !== accountId;
    if (identityChanged) {
      setDetail(undefined);
      setLoading(true);
    }
    setError(undefined);
    try {
      if (!accountId) throw new Error("missing account");
      const registry = await readAccountRegistry(database);
      const account = registry.accounts.find(
        (candidate) => candidate.id === accountId,
      );
      if (!account) {
        if (mounted.current && requestGeneration === generation.current) {
          loadedAccountId.current = accountId;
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
        loadedAccountId.current = accountId;
        setDetail({
          account,
          label: profile?.label,
          selected: registry.selected?.id === account.id,
          vaultAccountCount,
        });
        setLabelDraft(profile?.label ?? "");
        setRenaming(false);
      }
    } catch {
      if (mounted.current && requestGeneration === generation.current) {
        if (identityChanged) setDetail(undefined);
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
      setRemovalReviewVisible(false);
      const appState = AppState.addEventListener("change", (nextState) => {
        if (nextState !== "active") setRemovalReviewVisible(false);
      });
      void load();
      return () => {
        mounted.current = false;
        generation.current += 1;
        copyGeneration.current += 1;
        setDelegateCopied(false);
        setRemovalReviewVisible(false);
        appState.remove();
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
    let navigatingAway = false;
    setBusy(true);
    setError(undefined);
    try {
      if (detail.account.type === "watch") {
        await removeWatchAccount(watchDependencies, detail.account);
      } else {
        await removeSeedChild(dependencies, detail.account);
      }
      if (!mounted.current) {
        publishRegistryAfterInteractions();
        return;
      }
      allowNavigation.current = true;
      publishRegistryAfterNavigation();
      // Removal invalidates this detail. Reset nested account history before
      // showing the surviving list so Back can never reopen the removed route.
      router.dismissAll();
      navigatingAway = true;
    } catch {
      publishRegistryAfterInteractions();
      if (mounted.current) {
        setError(
          "Account removal did not finish. If the account is still listed, try again.",
        );
      }
    } finally {
      if (mounted.current && !navigatingAway) setBusy(false);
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

  const selectAccount = async () => {
    if (!detail || (detail.selected && !selectionSettlementPending) || busy)
      return;
    setBusy(true);
    setSelecting(true);
    setError(undefined);
    try {
      const registry = await selectCurrentAccount(
        database,
        nativeAuthorityCoordinator,
        walletConnect.withdrawAllSessionsForCurrentAccount,
        walletConnect.restoreCurrentAccount,
        detail.account.id,
      );
      if (registry.selected?.id !== detail.account.id) {
        throw new Error("Account did not remain selected");
      }
      if (!mounted.current) return;
      setDetail({ ...detail, selected: true });
      setSelectionSettlementPending(false);
      AccessibilityInfo.announceForAccessibility(
        `${detail.label || defaultAccountLabel(detail.account)} selected`,
      );
    } catch (cause) {
      if (mounted.current) {
        if (cause instanceof AccountSelectionSettlementPendingError) {
          setDetail({ ...detail, selected: true });
          setSelectionSettlementPending(true);
          setError(
            "The account changed, but secure access still needs to finish.",
          );
        } else if (cause instanceof PendingAccountActivationRequiredError) {
          setError(
            "Finish selecting the saved account before using another account.",
          );
        } else {
          setError(
            selectionSettlementPending
              ? "Secure access still could not finish. Try again."
              : "This account could not be selected. Try again.",
          );
        }
      }
    } finally {
      if (mounted.current) {
        setSelecting(false);
        setBusy(false);
      }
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
    setRemovalReviewVisible(true);
  };

  return (
    <WrenScreen
      backDisabled={busy}
      backLabel="Accounts"
      onBack={leave}
      subtitle={
        detail
          ? accountTypeLabel(detail.account)
          : "Public address and on-device controls."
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
            <WrenNotice tone="success" title="Account added" />
          ) : null}
          {error ? (
            <WrenNotice
              message={error}
              tone="danger"
              title="Account action stopped"
            />
          ) : null}
          <WrenFilmFrame seed={1}>
            <WrenSunkenWell style={styles.identity}>
              <Text selectable style={styles.identityAddress}>
                {detail.account.address}
              </Text>
              <WrenActionShelf style={styles.identityActions}>
                <WrenButton
                  accessibilityHint="Copies the full public address"
                  disabled={busy}
                  label={addressCopied ? "Copied" : "Copy address"}
                  onPress={() => void copyAddress()}
                  variant="secondary"
                />
                <WrenButton
                  disabled={busy || renaming}
                  label="Rename"
                  onPress={() => setRenaming(true)}
                  variant="secondary"
                />
              </WrenActionShelf>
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
                  <WrenActionShelf style={styles.renameActions}>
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
                  </WrenActionShelf>
                </View>
              ) : null}
            </WrenSunkenWell>
          </WrenFilmFrame>
          {selectionSettlementPending ? (
            <View style={styles.section}>
              <WrenNotice
                message="The account is selected. Finish secure access before using it."
                tone="info"
                title="Secure access needs finishing"
              />
              <WrenButton
                busy={selecting}
                busyLabel="Finishing secure access…"
                disabled={busy && !selecting}
                label="Finish secure access"
                onPress={() => void selectAccount()}
              />
            </View>
          ) : !detail.selected ? (
            <WrenListRow
              accessibilityHint="Selects this account for Wallet, Assets, Send, and Receive"
              disabled={busy}
              onPress={() => void selectAccount()}
              subtitle={
                walletConnect.state.sessions > 0
                  ? "Switches the wallet and disconnects connected apps"
                  : "Use in Wallet, Assets, Send, and Receive"
              }
              title={selecting ? "Selecting account…" : "Use this account"}
            />
          ) : null}
          {detail.account.type !== "watch" && detail.account.derivationPath ? (
            <WrenLedgerSection title="Account details">
              <WrenFactRow
                label="Derivation path"
                value={detail.account.derivationPath}
                valueRole="technical"
              />
            </WrenLedgerSection>
          ) : null}
          <Eip7702AwarenessFacts
            account={detail.account}
            copied={delegateCopied}
            onBusyChange={setBusy}
            onCopyDelegate={copyDelegate}
            state={awareness}
          />
          {detail.account.type === "watch" ? (
            <WrenFormSection title="Signing">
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
            </WrenFormSection>
          ) : null}
          {seedVaultId ? (
            <WrenFormSection title="Recovery phrase">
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
            </WrenFormSection>
          ) : privateKeyVaultId ? (
            <WrenFormSection title="Private key">
              <WrenButton
                accessibilityHint="Opens separate vault controls"
                disabled={busy}
                label="Vault settings"
                onPress={() => navigateOnce(`/vaults/${privateKeyVaultId}`)}
                variant="secondary"
              />
            </WrenFormSection>
          ) : null}
          <WrenFormSection title="Remove from Wren">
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
                ref={removalLauncherRef}
                variant="danger"
              />
            ) : (
              <Text style={styles.note}>
                This is the vault’s only account. Delete it from Vault settings.
              </Text>
            )}
          </WrenFormSection>
        </View>
      )}
      <WrenReviewOverlay
        confirmLabel="Remove account"
        consequence={
          detail?.account.type === "watch"
            ? "This removes only the tracked address and local label from this device. Blockchain funds remain on-chain."
            : "This removes the account from this device. It does not delete the vault or blockchain funds."
        }
        kind="destructive"
        onCancel={() => setRemovalReviewVisible(false)}
        onConfirm={() => {
          setRemovalReviewVisible(false);
          void remove();
        }}
        restoreFocusRef={removalLauncherRef}
        title={
          detail?.account.type === "watch"
            ? "Remove this Watch account?"
            : "Remove this account from Wren?"
        }
        visible={removalReviewVisible && detail !== undefined && !busy}
      />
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
    if (state.phase === "private" || state.phase === "loading") return null;
    return (
      <AwarenessSurface neutral>
        <Text accessibilityRole="header" style={styles.sectionTitle}>
          Delegation
        </Text>
        <Text style={styles.note}>
          Status unavailable on the active network.
        </Text>
      </AwarenessSurface>
    );
  }

  const { observation } = state;
  if (observation.status === "none") return null;

  const detail =
    observation.status === "nested"
      ? "The first delegate also has a delegation marker. Wren does not follow further delegations."
      : observation.status === "empty-delegate-code"
        ? "The configured RPC returned empty code for this delegate. This can also be a precompile."
        : null;
  return (
    <AwarenessSurface>
      <Text accessibilityRole="header" style={styles.sectionTitle}>
        Delegated account
      </Text>
      <View style={styles.awarenessAlert}>
        <WrenIcon
          accessibilityElementsHidden
          color={wrenColors.warning}
          name="alert"
          size={18}
        />
        <Text accessibilityRole="alert" style={styles.awarenessWarning}>
          {account.type === "watch"
            ? `This address uses contract code on ${observation.chainName}.`
            : `Contract code can change how this account behaves on ${observation.chainName}.`}
        </Text>
      </View>
      {detail ? <Text style={styles.note}>{detail}</Text> : null}
      <WrenFactRow
        label="Delegate"
        value={
          <Pressable
            accessibilityHint="Copies the full delegate address"
            accessibilityLabel={
              copied ? "Delegate address copied" : "Copy delegate address"
            }
            accessibilityRole="button"
            onPress={onCopyDelegate}
            style={({ pressed }) => [
              styles.delegateCopy,
              pressed && styles.delegateCopyPressed,
            ]}
          >
            <Text style={styles.mono}>
              {compactAddress(observation.delegate)}
            </Text>
            <WrenIcon
              color={copied ? wrenColors.success : wrenColors.textSecondary}
              name={copied ? "check" : "copy"}
              size={18}
            />
          </Pressable>
        }
      />
      {account.type !== "watch" ? (
        <Eip7702RevocationAction
          accountId={account.id}
          address={account.address}
          onBusyChange={onBusyChange}
        />
      ) : null}
      <WrenEvidenceText trust="configured-rpc">
        Checked through configured RPC · unverified
      </WrenEvidenceText>
    </AwarenessSurface>
  );
}

function AwarenessSurface({
  children,
  neutral = false,
}: PropsWithChildren<{ readonly neutral?: boolean }>) {
  return (
    <WrenFilmFrame seed={4}>
      <WrenSunkenWell
        style={[styles.awareness, neutral && styles.awarenessNeutral]}
      >
        {children}
      </WrenSunkenWell>
    </WrenFilmFrame>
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
  const navigateOnce = useSingleNavigation();
  const vault = useVaultLifecycle(database);
  const [busy, setBusy] = useState(false);
  const [reviewVisible, setReviewVisible] = useState(false);
  const [outcome, setOutcome] = useState<
    "submitted" | "needs-attention" | "failed"
  >();
  const active = useRef(false);
  const execution = useRef<AbortController | undefined>(undefined);
  const reviewLauncherRef = useRef<ComponentRef<typeof WrenButton>>(null);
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
          setReviewVisible(false);
          setBusy(false);
          onBusyChange(false);
        }
      });
      return () => {
        active.current = false;
        cancelSecureExecution();
        subscription.remove();
        onBusyChange(false);
        setBusy(false);
        setReviewVisible(false);
      };
    }, [cancelSecureExecution, onBusyChange]),
  );

  useEffect(
    () => () => {
      cancelSecureExecution();
    },
    [cancelSecureExecution],
  );

  if (vault.phase !== "ready" || vault.status.canRevokeEip7702 !== true) {
    return null;
  }

  const run = async () => {
    if (busy || !active.current) return;
    const controller = new AbortController();
    execution.current = controller;
    setBusy(true);
    setOutcome(undefined);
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
      if (result.outcome === "submitted") {
        setOutcome("submitted");
        navigateOnce({
          pathname: "/activity/[operationId]",
          params: { operationId: result.operation.operationId },
        });
      } else if (
        result.outcome === "uncertain" ||
        result.outcome === "signed-not-submitted"
      ) {
        setOutcome("needs-attention");
        navigateOnce({
          pathname: "/activity/[operationId]",
          params: { operationId: result.operation.operationId },
        });
      } else if (result.outcome === "rejected") {
        setOutcome(undefined);
      } else {
        setOutcome("failed");
      }
    } catch {
      if (active.current && !controller.signal.aborted) {
        setOutcome("failed");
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
    <View style={styles.revocationAction}>
      <WrenButton
        accessibilityHint="Opens a consequence review before the protected native signing review"
        busy={busy}
        busyLabel="Preparing secure review…"
        label="Remove delegation"
        onPress={() => {
          setOutcome(undefined);
          setReviewVisible(true);
        }}
        ref={reviewLauncherRef}
        variant="danger"
      />
      {outcome === "submitted" ? (
        <WrenNotice
          message="Opening its transaction details. Clearance still requires the receipt and empty-code checks."
          tone="pending"
          title="Removal submitted"
        />
      ) : outcome === "needs-attention" ? (
        <WrenNotice
          message="Review Activity before retrying. Wren will not create another signature automatically."
          tone="uncertain"
          title="Submission needs attention"
        />
      ) : outcome === "failed" ? (
        <WrenNotice
          message="The secure removal did not finish. Nothing new was signed automatically."
          tone="danger"
          title="Delegation not removed"
        />
      ) : null}
      <WrenReviewOverlay
        confirmLabel="Enter native review"
        consequence="Review two linked signatures. Network fees apply."
        kind="destructive"
        onCancel={() => setReviewVisible(false)}
        onConfirm={() => {
          setReviewVisible(false);
          // This app overlay grants no signing authority. The existing native
          // reviewer still owns the exact transaction decision and signatures.
          void run();
        }}
        restoreFocusRef={reviewLauncherRef}
        title="Remove this delegation?"
        visible={reviewVisible && !busy}
      >
        <WrenNotice
          message="A receipt alone does not confirm the delegation is cleared."
          tone="warning"
          title="Confirmation requires another check"
        />
      </WrenReviewOverlay>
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
  content: { gap: wrenSpace[4] },
  awareness: {
    backgroundColor: wrenColors.warningSoft,
    gap: wrenSpace[3],
    padding: wrenSpace[4],
  },
  awarenessNeutral: { backgroundColor: "rgba(5, 8, 6, 0.58)" },
  identity: {
    gap: wrenSpace[3],
    padding: wrenSpace[4],
  },
  identityAddress: {
    ...wrenTextStyles.mono,
    color: wrenColors.textPrimary,
  },
  identityActions: { justifyContent: "flex-start" },
  rename: { gap: wrenSpace[3] },
  renameActions: { justifyContent: "flex-start" },
  section: { gap: wrenSpace[3] },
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
  delegateCopy: {
    alignItems: "center",
    flexDirection: "row",
    gap: wrenSpace[2],
    justifyContent: "flex-end",
    minHeight: wrenTargets.action,
  },
  delegateCopyPressed: { opacity: 0.72 },
  revocationAction: { gap: wrenSpace[3] },
});
