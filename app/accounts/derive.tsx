import {
  useFocusEffect,
  useLocalSearchParams,
  useNavigation,
  useRouter,
} from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState, StyleSheet, Text, View } from "react-native";

import { usePublicDatabase } from "../../src/components/PublicDatabaseProvider";
import WrenVaultModule from "../../modules/wren-vault";
import {
  AccountSelectionSettlementPendingError,
  selectCurrentAccount,
} from "../../src/application/accountRegistry";
import { readPendingAccountActivation } from "../../src/adapters/sqlite/pendingAccountActivation";
import {
  canDeriveSeedAccounts,
  DerivedSeedAccountSettlementPendingError,
  deriveSeedAccount as deriveSeedAccountInVault,
} from "../../src/application/nativeSeedAccountDerivation";
import {
  nativeAuthorityCoordinator,
  refreshNativeSecretAccountAuthority,
} from "../../src/application/nativeSecretAccounts";
import { readActiveSeedVaultDerivationSnapshot } from "../../src/adapters/sqlite/secretAccounts";
import { WrenButton } from "../../src/components/WrenButton";
import { WrenActionShelf } from "../../src/components/WrenActionShelf";
import { WrenInput } from "../../src/components/WrenInput";
import {
  WrenFactRow,
  WrenFormSection,
  WrenLedgerSection,
} from "../../src/components/WrenLedger";
import { WrenNotice } from "../../src/components/WrenNotice";
import { WrenScreen } from "../../src/components/WrenScreen";
import { WrenStateView } from "../../src/components/WrenStateView";
import { useSingleAction } from "../../src/components/useSingleAction";
import { useSingleNavigation } from "../../src/components/useSingleNavigation";
import { useWalletConnectContext } from "../../src/components/walletConnect/WalletConnectProvider";
import { useVaultLifecycle } from "../../src/application/useVaultLifecycle";
import {
  defaultSeedAccountNumber,
  deriveSeedAccount,
  MAX_SEED_ACCOUNT_NUMBER,
  MIN_SEED_ACCOUNT_NUMBER,
  seedAccountDerivationFromPath,
} from "../../src/domain/seedAccountDerivation";
import {
  useWrenLargeTextLayout,
  wrenColors,
  wrenSpace,
  wrenTextStyles,
} from "../../src/design/wren";
import type { Account } from "../../src/domain/account";
import { PendingAccountActivationRequiredError } from "../../src/application/pendingAccountActivation";

const VAULT_ID = /^[0-9a-f]{32}$/;

type RouteState =
  | { readonly phase: "loading" }
  | {
      readonly phase: "ready";
      readonly accountNumber: number;
      readonly usedAccountNumbers: readonly number[];
      readonly usedAccounts: readonly Readonly<{
        accountNumber: number;
        accountId: string;
      }>[];
    }
  | { readonly phase: "unavailable"; readonly message: string };

export default function DeriveAccountScreen() {
  if (WrenVaultModule.qualificationBuild !== true) {
    return <DerivationUnavailableScreen />;
  }
  return <EnabledDeriveAccountScreen />;
}

/** Distribution mounts no database or vault hooks for a disabled direct route. */
function DerivationUnavailableScreen() {
  const router = useRouter();
  const leaveFlight = useSingleAction();
  const leave = () => {
    leaveFlight.run(() => {
      if (router.canGoBack()) router.back();
      else router.replace("/accounts");
    });
  };
  return (
    <WrenScreen
      backLabel="Accounts"
      onBack={leave}
      title="Account derivation unavailable"
    >
      <WrenStateView
        actionLabel="Back to accounts"
        kind="empty"
        message="Account derivation is not available in this build. Nothing was changed."
        onAction={leave}
        title="Unavailable in this build"
      />
    </WrenScreen>
  );
}

function EnabledDeriveAccountScreen() {
  const largeText = useWrenLargeTextLayout();
  const database = usePublicDatabase();
  const navigateOnce = useSingleNavigation();
  const navigation = useNavigation();
  const params = useLocalSearchParams<{ vaultId?: string | string[] }>();
  const router = useRouter();
  const deriveFlight = useSingleAction();
  const { controller: walletConnect } = useWalletConnectContext();
  const vaultLifecycle = useVaultLifecycle(database);
  const vaultReady = vaultLifecycle.phase === "ready";
  const canStoreSecrets =
    vaultLifecycle.phase === "ready" && vaultLifecycle.status.canStoreSecrets;
  const nativeAvailable = vaultReady && canStoreSecrets;
  const derivationAvailable =
    vaultLifecycle.phase === "ready" &&
    canDeriveSeedAccounts(vaultLifecycle.status);
  const vaultId = useMemo(
    () =>
      typeof params.vaultId === "string" && VAULT_ID.test(params.vaultId)
        ? params.vaultId
        : undefined,
    [params.vaultId],
  );
  const [state, setState] = useState<RouteState>({ phase: "loading" });
  const [accountNumberDraft, setAccountNumberDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState(false);
  const [activationError, setActivationError] = useState(false);
  const [reconciliationPending, setReconciliationPending] = useState(false);
  const [selectionCommitted, setSelectionCommitted] = useState(false);
  const [navigationPending, setNavigationPending] = useState(false);
  const [pendingActivationId, setPendingActivationId] =
    useState<Account["id"]>();
  const mounted = useRef(false);
  const loadGeneration = useRef(0);
  const mutationPending = useRef(false);
  const allowNavigation = useRef(false);

  const load = useCallback(async () => {
    const request = ++loadGeneration.current;
    setFailure(false);
    try {
      const pendingAccountId = await readPendingAccountActivation(database);
      if (
        pendingAccountId &&
        mounted.current &&
        AppState.currentState === "active" &&
        request === loadGeneration.current
      ) {
        setPendingActivationId(pendingAccountId);
        setReconciliationPending(false);
        setSelectionCommitted(false);
        setActivationError(true);
        return;
      }
    } catch {
      if (
        mounted.current &&
        AppState.currentState === "active" &&
        request === loadGeneration.current
      ) {
        setState({
          phase: "unavailable",
          message: "Saved account setup could not be checked.",
        });
      }
      return;
    }
    if (!nativeAvailable || !derivationAvailable) {
      if (!vaultReady) {
        setState({ phase: "loading" });
      } else {
        setState({
          phase: "unavailable",
          message:
            "Secure storage and authentication are not available on this device.",
        });
      }
      return;
    }
    if (!vaultId) {
      setState({
        phase: "unavailable",
        message: "This recovery phrase vault is not available.",
      });
      return;
    }
    setState({ phase: "loading" });
    try {
      const snapshot = await readActiveSeedVaultDerivationSnapshot(
        database,
        vaultId,
      );
      const usedAccounts = snapshot.accounts.map((account) => ({
        accountId: account.id,
        accountNumber: seedAccountDerivationFromPath(
          account.derivationPath ?? "",
        ).accountNumber,
      }));
      const usedAccountNumbers = usedAccounts.map(
        ({ accountNumber }) => accountNumber,
      );
      const accountNumber = defaultSeedAccountNumber(usedAccountNumbers);
      if (
        mounted.current &&
        AppState.currentState === "active" &&
        request === loadGeneration.current
      ) {
        setAccountNumberDraft(String(accountNumber));
        setState({
          phase: "ready",
          accountNumber,
          usedAccountNumbers,
          usedAccounts,
        });
      }
    } catch {
      if (
        mounted.current &&
        AppState.currentState === "active" &&
        request === loadGeneration.current
      ) {
        setState({
          phase: "unavailable",
          message: "This recovery phrase vault is not available.",
        });
      }
    }
  }, [database, derivationAvailable, nativeAvailable, vaultId, vaultReady]);

  useFocusEffect(
    useCallback(() => {
      mounted.current = true;
      void load();
      const appState = AppState.addEventListener("change", (nextState) => {
        if (nextState === "active") {
          void load();
        }
      });
      return () => {
        mounted.current = false;
        loadGeneration.current += 1;
        appState.remove();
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

  const finishActivationNavigation = useCallback(() => {
    if (!mounted.current || AppState.currentState !== "active") return false;
    allowNavigation.current = true;
    setNavigationPending(false);
    router.dismissTo("/");
    return true;
  }, [router]);

  useEffect(() => {
    if (!navigationPending) return;
    const resume = () => {
      finishActivationNavigation();
    };
    resume();
    const subscription = AppState.addEventListener("change", (nextState) => {
      if (nextState === "active") resume();
    });
    return () => subscription.remove();
  }, [finishActivationNavigation, navigationPending]);

  const activateSavedAccount = async (
    accountId: Account["id"],
    reconcileFirst = false,
  ) => {
    if (reconcileFirst) {
      await refreshNativeSecretAccountAuthority(database);
      if (mounted.current && AppState.currentState === "active") {
        setReconciliationPending(false);
      }
    }
    await nativeAuthorityCoordinator.waitForLifecycleLock();
    if (AppState.currentState !== "active") {
      throw new Error("Account selection needs a foreground retry");
    }
    const selected = await selectCurrentAccount(
      database,
      nativeAuthorityCoordinator,
      walletConnect.withdrawAllSessionsForCurrentAccount,
      walletConnect.restoreCurrentAccount,
      accountId,
    );
    if (selected.selected?.id !== accountId) {
      throw new Error("Saved account did not become primary");
    }
    setPendingActivationId(undefined);
    setSelectionCommitted(false);
    if (!finishActivationNavigation() && mounted.current) {
      setNavigationPending(true);
    }
  };

  const retryActivation = () => {
    if (!pendingActivationId || busy || mutationPending.current) return;
    deriveFlight.run(async () => {
      mutationPending.current = true;
      setBusy(true);
      setActivationError(false);
      try {
        await activateSavedAccount(pendingActivationId, reconciliationPending);
      } catch (cause) {
        if (mounted.current) {
          setActivationError(true);
          setSelectionCommitted(
            cause instanceof AccountSelectionSettlementPendingError,
          );
        }
      } finally {
        mutationPending.current = false;
        if (mounted.current) setBusy(false);
      }
    });
  };

  const derive = () => {
    if (
      state.phase !== "ready" ||
      !vaultId ||
      busy ||
      mutationPending.current ||
      !nativeAvailable ||
      state.usedAccountNumbers.includes(state.accountNumber)
    ) {
      return;
    }
    deriveFlight.run(async () => {
      if (mutationPending.current) return;
      mutationPending.current = true;
      setBusy(true);
      setFailure(false);
      try {
        const result = await deriveSeedAccountInVault(database, {
          vaultId,
          accountNumber: state.accountNumber,
        });
        if (!mounted.current) return;
        if (result.outcome === "cancelled") {
          return;
        }
        setPendingActivationId(result.account.id);
        setReconciliationPending(false);
        setSelectionCommitted(false);
        setActivationError(false);
        if (AppState.currentState !== "active") return;
        try {
          await activateSavedAccount(result.account.id);
        } catch (cause) {
          if (mounted.current) {
            setActivationError(true);
            setSelectionCommitted(
              cause instanceof AccountSelectionSettlementPendingError,
            );
          }
        }
      } catch (cause) {
        if (!mounted.current) return;
        if (cause instanceof DerivedSeedAccountSettlementPendingError) {
          setPendingActivationId(cause.account.id);
          setReconciliationPending(true);
          setSelectionCommitted(false);
          setActivationError(true);
        } else if (cause instanceof PendingAccountActivationRequiredError) {
          setPendingActivationId(cause.accountId);
          setReconciliationPending(false);
          setSelectionCommitted(false);
          setActivationError(true);
        } else if (AppState.currentState === "active") {
          setFailure(true);
        }
      } finally {
        mutationPending.current = false;
        if (mounted.current) setBusy(false);
      }
    });
  };

  const chooseAccountNumber = (accountNumber: number) => {
    if (state.phase !== "ready" || busy) return;
    setFailure(false);
    setAccountNumberDraft(String(accountNumber));
    setState({ ...state, accountNumber });
  };

  const editAccountNumber = (value: string) => {
    if (!/^\d{0,3}$/u.test(value)) return;
    if (value === "") {
      setAccountNumberDraft("");
      return;
    }
    const candidate = Number(value);
    if (
      !Number.isSafeInteger(candidate) ||
      candidate < MIN_SEED_ACCOUNT_NUMBER ||
      candidate > MAX_SEED_ACCOUNT_NUMBER
    ) {
      return;
    }
    chooseAccountNumber(candidate);
  };

  const accountNumber =
    state.phase === "ready" ? state.accountNumber : MIN_SEED_ACCOUNT_NUMBER;
  const accountNumberAlreadyAdded =
    state.phase === "ready" && state.usedAccountNumbers.includes(accountNumber);
  const existingAccount =
    state.phase === "ready"
      ? state.usedAccounts.find(
          (candidate) => candidate.accountNumber === accountNumber,
        )
      : undefined;
  const derivationPath = deriveSeedAccount(accountNumber).derivationPath;

  return (
    <WrenScreen
      actionShelf={
        navigationPending ? undefined : pendingActivationId ||
          state.phase === "ready" ? (
          <WrenActionShelf>
            <WrenButton
              busy={busy}
              busyLabel={
                selectionCommitted
                  ? "Finishing secure access…"
                  : reconciliationPending
                    ? "Finishing secure setup…"
                    : pendingActivationId
                      ? "Selecting account…"
                      : "Adding account…"
              }
              disabled={
                !pendingActivationId &&
                (accountNumberAlreadyAdded || !nativeAvailable)
              }
              label={
                pendingActivationId
                  ? selectionCommitted
                    ? "Finish secure access"
                    : reconciliationPending
                      ? "Finish secure setup"
                      : "Try selecting the account"
                  : "Add account"
              }
              onPress={pendingActivationId ? retryActivation : derive}
            />
          </WrenActionShelf>
        ) : undefined
      }
      backDisabled={busy}
      backLabel="Accounts"
      onBack={leave}
      subtitle="Add another address from this recovery phrase."
      title="Add another account"
    >
      {navigationPending ? (
        <WrenNotice
          message="Account selected. Opening wallet when ready."
          tone="pending"
          title="Opening wallet"
        />
      ) : pendingActivationId ? (
        <WrenNotice
          message={
            activationError
              ? selectionCommitted
                ? "Account selected. Finish secure access to continue."
                : reconciliationPending
                  ? "The account is saved, but secure setup did not finish. Try again."
                  : "The account is saved, but it could not be selected. Try again."
              : "The account is saved. Wren is selecting it now."
          }
          tone={activationError ? "warning" : "pending"}
          title={selectionCommitted ? "Account selected" : "Account saved"}
        />
      ) : state.phase === "loading" ? (
        <WrenStateView
          kind="loading"
          message="Checking this recovery phrase."
          title="Loading account options…"
        />
      ) : state.phase === "unavailable" ? (
        <WrenStateView
          actionLabel="Back to accounts"
          kind="error"
          message={state.message}
          onAction={leave}
          title="Account derivation unavailable"
        />
      ) : (
        <View style={styles.content}>
          <WrenFormSection title="Account number">
            <View
              style={[
                styles.pickerControls,
                largeText && styles.pickerControlsLargeText,
              ]}
            >
              <WrenButton
                accessibilityLabel="Previous account number"
                disabled={busy || accountNumber <= MIN_SEED_ACCOUNT_NUMBER}
                label="Previous"
                onPress={() => chooseAccountNumber(accountNumber - 1)}
                style={styles.pickerButton}
                variant="secondary"
              />
              <WrenInput
                accessibilityLabel={`Account number ${accountNumber}, from ${MIN_SEED_ACCOUNT_NUMBER} to ${MAX_SEED_ACCOUNT_NUMBER}`}
                editable={!busy}
                inputMode="numeric"
                keyboardType="number-pad"
                label="Account number"
                labelVisible={false}
                maxLength={3}
                onBlur={() => setAccountNumberDraft(String(accountNumber))}
                onChangeText={editAccountNumber}
                onSubmitEditing={() =>
                  setAccountNumberDraft(String(accountNumber))
                }
                selectTextOnFocus
                style={styles.accountNumberInput}
                value={accountNumberDraft}
                valueRole="technical"
              />
              <WrenButton
                accessibilityLabel="Next account number"
                disabled={busy || accountNumber >= MAX_SEED_ACCOUNT_NUMBER}
                label="Next"
                onPress={() => chooseAccountNumber(accountNumber + 1)}
                style={styles.pickerButton}
                variant="secondary"
              />
            </View>
            {accountNumberAlreadyAdded ? (
              <Text
                accessibilityLiveRegion="polite"
                style={styles.alreadyAdded}
              >
                Already added
              </Text>
            ) : null}
            {existingAccount ? (
              <WrenButton
                disabled={busy}
                label="View account"
                onPress={() =>
                  navigateOnce({
                    pathname: "/accounts/[id]",
                    params: { id: existingAccount.accountId },
                  })
                }
                variant="secondary"
              />
            ) : null}
          </WrenFormSection>
          <WrenLedgerSection title="Public account details">
            <WrenFactRow
              label="Derivation path"
              value={derivationPath}
              valueRole="technical"
            />
          </WrenLedgerSection>
          {failure ? (
            <WrenNotice
              message="Try again."
              tone="danger"
              title="Account could not be added"
            />
          ) : null}
        </View>
      )}
    </WrenScreen>
  );
}

const styles = StyleSheet.create({
  content: { gap: wrenSpace[5] },
  pickerControls: {
    alignItems: "center",
    flexDirection: "row",
    gap: wrenSpace[2],
  },
  pickerControlsLargeText: {
    alignItems: "stretch",
    flexDirection: "column",
  },
  pickerButton: { flex: 1 },
  accountNumberInput: { minWidth: 76, textAlign: "center" },
  alreadyAdded: { ...wrenTextStyles.small, color: wrenColors.warning },
});
