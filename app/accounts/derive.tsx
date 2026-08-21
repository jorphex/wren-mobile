import {
  useFocusEffect,
  useLocalSearchParams,
  useNavigation,
  useRouter,
} from "expo-router";
import { useSQLiteContext } from "expo-sqlite";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState, StyleSheet, Text, View } from "react-native";

import WrenVaultModule from "../../modules/wren-vault";
import {
  canDeriveSeedAccounts,
  deriveSeedAccount as deriveSeedAccountInVault,
} from "../../src/application/nativeSeedAccountDerivation";
import { readActiveSeedVaultDerivationSnapshot } from "../../src/adapters/sqlite/secretAccounts";
import { WrenButton } from "../../src/components/WrenButton";
import { WrenScreen } from "../../src/components/WrenScreen";
import { WrenStateView } from "../../src/components/WrenStateView";
import { useSingleAction } from "../../src/components/useSingleAction";
import { useSingleNavigation } from "../../src/components/useSingleNavigation";
import { useVaultLifecycle } from "../../src/application/useVaultLifecycle";
import {
  defaultSeedAccountNumber,
  deriveSeedAccount,
  MAX_SEED_ACCOUNT_NUMBER,
  MIN_SEED_ACCOUNT_NUMBER,
  seedAccountDerivationFromPath,
} from "../../src/domain/seedAccountDerivation";
import { wrenColors, wrenSpace, wrenTextStyles } from "../../src/design/wren";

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
  const database = useSQLiteContext();
  const navigateOnce = useSingleNavigation();
  const navigation = useNavigation();
  const params = useLocalSearchParams<{ vaultId?: string | string[] }>();
  const router = useRouter();
  const deriveFlight = useSingleAction();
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
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState(false);
  const mounted = useRef(false);
  const operationGeneration = useRef(0);
  const allowNavigation = useRef(false);

  const load = useCallback(async () => {
    const request = ++operationGeneration.current;
    setFailure(false);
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
        request === operationGeneration.current
      ) {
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
        request === operationGeneration.current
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
          return;
        }
        operationGeneration.current += 1;
        setBusy(false);
        deriveFlight.release();
      });
      return () => {
        mounted.current = false;
        operationGeneration.current += 1;
        appState.remove();
        deriveFlight.release();
      };
    }, [deriveFlight, load]),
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

  const derive = () => {
    if (
      state.phase !== "ready" ||
      !vaultId ||
      busy ||
      !nativeAvailable ||
      state.usedAccountNumbers.includes(state.accountNumber)
    ) {
      return;
    }
    deriveFlight.run(async () => {
      const request = ++operationGeneration.current;
      setBusy(true);
      setFailure(false);
      try {
        const result = await deriveSeedAccountInVault(database, {
          vaultId,
          accountNumber: state.accountNumber,
        });
        if (
          !mounted.current ||
          AppState.currentState !== "active" ||
          request !== operationGeneration.current
        ) {
          return;
        }
        if (result.outcome === "cancelled") {
          return;
        }
        allowNavigation.current = true;
        router.replace({
          pathname: "/accounts/[id]",
          params: { added: "1", id: result.account.id },
        });
      } catch {
        if (
          mounted.current &&
          AppState.currentState === "active" &&
          request === operationGeneration.current
        ) {
          setFailure(true);
        }
      } finally {
        if (
          mounted.current &&
          AppState.currentState === "active" &&
          request === operationGeneration.current
        ) {
          setBusy(false);
        }
      }
    });
  };

  const chooseAccountNumber = (accountNumber: number) => {
    if (state.phase !== "ready" || busy) return;
    setFailure(false);
    setState({ ...state, accountNumber });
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
      backDisabled={busy}
      backLabel="Accounts"
      onBack={leave}
      subtitle="Add another address from this recovery phrase."
      title="Add another account"
    >
      {state.phase === "loading" ? (
        <WrenStateView
          kind="loading"
          message="Checking this recovery phrase vault."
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
          <View style={styles.picker}>
            <Text accessibilityRole="header" style={styles.sectionTitle}>
              Account number
            </Text>
            <View style={styles.pickerControls}>
              <WrenButton
                accessibilityLabel="Previous account number"
                disabled={busy || accountNumber <= MIN_SEED_ACCOUNT_NUMBER}
                label="Previous"
                onPress={() => chooseAccountNumber(accountNumber - 1)}
                style={styles.pickerButton}
                variant="secondary"
              />
              <Text
                accessibilityLabel={`Account number ${accountNumber}, from ${MIN_SEED_ACCOUNT_NUMBER} to ${MAX_SEED_ACCOUNT_NUMBER}`}
                accessibilityLiveRegion="polite"
                style={styles.accountNumber}
              >
                {accountNumber}
              </Text>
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
          </View>
          <View style={styles.fact}>
            <Text style={styles.label}>Derivation path</Text>
            <Text selectable style={styles.path}>
              {derivationPath}
            </Text>
          </View>
          <View style={styles.warning}>
            <Text style={styles.warningText}>
              This creates a new public address from this recovery phrase. It
              does not move funds from your existing account.
            </Text>
          </View>
          {failure ? (
            <View accessibilityRole="alert" style={styles.failure}>
              <Text accessibilityRole="header" style={styles.failureTitle}>
                Account could not be added
              </Text>
              <Text style={styles.failureText}>Nothing was changed.</Text>
            </View>
          ) : null}
          <WrenButton
            busy={busy}
            busyLabel="Adding account…"
            disabled={accountNumberAlreadyAdded || !nativeAvailable}
            label="Add account"
            onPress={derive}
          />
        </View>
      )}
    </WrenScreen>
  );
}

const styles = StyleSheet.create({
  content: { gap: wrenSpace[5] },
  body: { ...wrenTextStyles.body, color: wrenColors.textSecondary },
  picker: { gap: wrenSpace[2] },
  pickerControls: {
    alignItems: "center",
    flexDirection: "row",
    gap: wrenSpace[2],
  },
  pickerButton: { flex: 1 },
  accountNumber: {
    ...wrenTextStyles.mono,
    color: wrenColors.textPrimary,
    minWidth: 36,
    textAlign: "center",
  },
  alreadyAdded: { ...wrenTextStyles.small, color: wrenColors.warning },
  sectionTitle: { ...wrenTextStyles.body, color: wrenColors.textPrimary },
  fact: { gap: wrenSpace[1] },
  label: { ...wrenTextStyles.small, color: wrenColors.textMuted },
  path: { ...wrenTextStyles.mono, color: wrenColors.textPrimary },
  warning: {
    backgroundColor: wrenColors.warningSoft,
    borderColor: wrenColors.warning,
    borderRadius: 5,
    borderWidth: 1,
    padding: wrenSpace[4],
  },
  warningText: { ...wrenTextStyles.body, color: wrenColors.textPrimary },
  failure: {
    backgroundColor: wrenColors.dangerSoft,
    borderColor: wrenColors.danger,
    borderRadius: 5,
    borderWidth: 1,
    gap: wrenSpace[1],
    padding: wrenSpace[4],
  },
  failureTitle: { ...wrenTextStyles.body, color: wrenColors.danger },
  failureText: { ...wrenTextStyles.small, color: wrenColors.textPrimary },
});
