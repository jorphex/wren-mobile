import { useFocusEffect, useNavigation, useRouter } from "expo-router";
import { useSQLiteContext } from "expo-sqlite";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  AppState,
  PixelRatio,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";

import {
  AccountSelectionSettlementPendingError,
  selectCurrentAccount,
} from "../../src/application/accountRegistry";
import {
  createPrivateKeyAccount,
  createSeedAccount,
  importKeystoreAccount,
  importMnemonicAccount,
  importPrivateKeyAccount,
  nativeAuthorityCoordinator,
  NativeSecretAccountSettlementPendingError,
  PendingAccountActivationRequiredError,
  refreshNativeSecretAccountAuthority,
  recoverInterruptedSecretAccount,
} from "../../src/application/nativeSecretAccounts";
import { readPendingAccountActivation } from "../../src/adapters/sqlite/pendingAccountActivation";
import { nativeSecretFlowFailureMessage } from "../../src/application/nativeSecretFlowPresentation";
import { useVaultLifecycle } from "../../src/application/useVaultLifecycle";
import {
  AccountSetupGroup,
  AccountSetupOption,
} from "../../src/components/accounts/AccountSetupOptions";
import { WrenActionShelf } from "../../src/components/WrenActionShelf";
import { WrenButton } from "../../src/components/WrenButton";
import { WrenNotice } from "../../src/components/WrenNotice";
import { WrenScreen } from "../../src/components/WrenScreen";
import { useSingleNavigation } from "../../src/components/useSingleNavigation";
import { useWalletConnectContext } from "../../src/components/walletConnect/WalletConnectProvider";
import { wrenSpace } from "../../src/design/wren";
import type { Account } from "../../src/domain/account";

type NativeAccountFlow =
  | "create-seed"
  | "create-key"
  | "import-seed"
  | "import-key"
  | "import-keystore"
  | "recover-interrupted";

function isMnemonicGenerationFailure(cause: unknown): boolean {
  return (
    typeof cause === "object" &&
    cause !== null &&
    "code" in cause &&
    (cause as { readonly code?: unknown }).code ===
      "E_SECRET_FLOW_MNEMONIC_GENERATION"
  );
}

export default function AddAccountScreen() {
  const database = useSQLiteContext();
  const navigation = useNavigation();
  const router = useRouter();
  const navigateOnce = useSingleNavigation();
  const vault = useVaultLifecycle(database);
  const walletConnect = useWalletConnectContext().controller;
  const { width } = useWindowDimensions();
  const stackRetryActions = width < 360 || PixelRatio.getFontScale() > 1.2;
  const operationPending = useRef(false);
  const allowNavigation = useRef(false);
  const mounted = useRef(false);
  const pendingReadGeneration = useRef(0);
  const [activeFlow, setActiveFlow] = useState<NativeAccountFlow>();
  const [retryFlow, setRetryFlow] = useState<NativeAccountFlow>();
  const [activationPending, setActivationPending] = useState(false);
  const [navigationPending, setNavigationPending] = useState(false);
  const [error, setError] = useState<string>();
  const [pendingActivation, setPendingActivation] = useState<
    Readonly<{
      accountId: Account["id"];
      reconcileFirst: boolean;
      selectionCommitted: boolean;
    }>
  >();
  const localSecretsAvailable =
    vault.phase === "ready" && vault.status.canStoreSecrets;
  const keystoreImportAvailable =
    localSecretsAvailable && vault.status.canImportKeystore;
  const recoverableVaultId =
    vault.phase === "ready" ? vault.recoverableVaultIds[0] : undefined;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useFocusEffect(
    useCallback(() => {
      const generation = ++pendingReadGeneration.current;
      void readPendingAccountActivation(database)
        .then((accountId) => {
          if (
            !mounted.current ||
            generation !== pendingReadGeneration.current
          ) {
            return;
          }
          if (accountId) {
            setPendingActivation({
              accountId,
              reconcileFirst: false,
              selectionCommitted: false,
            });
            setError(
              "Finish selecting the saved account before adding another.",
            );
          } else if (!operationPending.current && !navigationPending) {
            // A prior native failure or settled retry must not strand this route in its old
            // presentation after the durable singleton says there is nothing left to finish.
            setPendingActivation(undefined);
            setError(undefined);
            setRetryFlow(undefined);
          }
        })
        .catch(() => {
          // Startup and the next focused read retain the durable retry authority.
        });
      return () => {
        pendingReadGeneration.current += 1;
      };
    }, [database, navigationPending]),
  );

  useEffect(
    () =>
      navigation.addListener("beforeRemove", (event) => {
        if (
          (activeFlow !== undefined || activationPending) &&
          !allowNavigation.current
        ) {
          event.preventDefault();
        }
      }),
    [activeFlow, activationPending, navigation],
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

  const activateAndOpenWallet = async (
    accountId: Account["id"],
    reconcileFirst = false,
  ) => {
    if (mounted.current) {
      setActivationPending(true);
      setPendingActivation(undefined);
    }
    if (reconcileFirst) await refreshNativeSecretAccountAuthority(database);
    await nativeAuthorityCoordinator.waitForLifecycleLock();
    if (AppState.currentState !== "active") {
      throw new Error("Account selection needs a foreground retry");
    }
    const registry = await selectCurrentAccount(
      database,
      nativeAuthorityCoordinator,
      walletConnect.withdrawAllSessionsForCurrentAccount,
      walletConnect.restoreCurrentAccount,
      accountId,
    );
    if (registry.selected?.id !== accountId) {
      throw new Error("The new account did not remain selected");
    }
    if (!finishActivationNavigation() && mounted.current) {
      setNavigationPending(true);
    }
  };

  const beginNativeFlow = async (flow: NativeAccountFlow) => {
    if (operationPending.current) return;
    if (flow === "recover-interrupted") {
      if (!recoverableVaultId) return;
    } else if (!localSecretsAvailable) return;
    operationPending.current = true;
    // The focused durable read may still be in flight. It describes the state before this
    // protected action and must not clear the action's eventual error or retry affordance.
    pendingReadGeneration.current += 1;
    setActiveFlow(flow);
    setError(undefined);
    setRetryFlow(undefined);
    setPendingActivation(undefined);
    let admittedAccountId: Account["id"] | undefined;
    try {
      if (flow === "recover-interrupted") {
        const vaultId = recoverableVaultId;
        if (!vaultId) return;
        const result = await recoverInterruptedSecretAccount(database, vaultId);
        if (result.outcome === "admitted") {
          admittedAccountId = result.account.id;
          await activateAndOpenWallet(result.account.id);
        }
        return;
      }
      const result =
        flow === "create-seed"
          ? await createSeedAccount(database, 12)
          : flow === "create-key"
            ? await createPrivateKeyAccount(database)
            : flow === "import-seed"
              ? await importMnemonicAccount(database)
              : flow === "import-key"
                ? await importPrivateKeyAccount(database)
                : await importKeystoreAccount(database);
      if (result.outcome === "admitted") {
        admittedAccountId = result.account.id;
        await activateAndOpenWallet(result.account.id);
      }
    } catch (cause) {
      if (!mounted.current) return;
      if (cause instanceof NativeSecretAccountSettlementPendingError) {
        admittedAccountId = cause.account.id;
        setPendingActivation({
          accountId: cause.account.id,
          reconcileFirst: true,
          selectionCommitted: false,
        });
        setError("The account was saved. Finish secure setup to select it.");
        setRetryFlow(undefined);
        return;
      }
      if (cause instanceof AccountSelectionSettlementPendingError) {
        setPendingActivation({
          accountId: cause.accountId,
          reconcileFirst: false,
          selectionCommitted: true,
        });
        setError("Account selected. Finish secure access to continue.");
        setRetryFlow(undefined);
        return;
      }
      if (cause instanceof PendingAccountActivationRequiredError) {
        setPendingActivation({
          accountId: cause.accountId,
          reconcileFirst: false,
          selectionCommitted: false,
        });
        setError("Finish selecting the saved account before adding another.");
        setRetryFlow(undefined);
        return;
      }
      if (admittedAccountId) {
        setPendingActivation({
          accountId: admittedAccountId,
          reconcileFirst: false,
          selectionCommitted: false,
        });
        setError(
          "The account was added, but Wren could not select it. Try again.",
        );
        setRetryFlow(undefined);
      } else if (isMnemonicGenerationFailure(cause)) {
        setError(
          "Recovery phrase generation failed. No wallet was added. Try again.",
        );
        setRetryFlow(flow);
      } else {
        setError(nativeSecretFlowFailureMessage(cause));
        setRetryFlow(flow);
      }
    } finally {
      operationPending.current = false;
      if (mounted.current) {
        setActiveFlow(undefined);
        setActivationPending(false);
      }
    }
  };

  const retryPendingActivation = () => {
    if (operationPending.current || !pendingActivation) return;
    operationPending.current = true;
    setError(undefined);
    void activateAndOpenWallet(
      pendingActivation.accountId,
      pendingActivation.reconcileFirst,
    )
      .catch((cause) => {
        if (mounted.current) {
          if (cause instanceof AccountSelectionSettlementPendingError) {
            setPendingActivation({
              accountId: cause.accountId,
              reconcileFirst: false,
              selectionCommitted: true,
            });
            setError("Account selected. Finish secure access to continue.");
          } else {
            setPendingActivation(pendingActivation);
            setError("Wren still could not select this account. Try again.");
          }
        }
      })
      .finally(() => {
        operationPending.current = false;
        if (mounted.current) setActivationPending(false);
      });
  };

  const retryOrdinaryFailure = () => {
    const flow = retryFlow;
    if (!flow || operationPending.current || pendingActivation) return;
    void beginNativeFlow(flow);
  };

  const dismissOrdinaryFailure = () => {
    if (pendingActivation) return;
    setError(undefined);
    setRetryFlow(undefined);
  };

  return (
    <WrenScreen
      actionShelf={
        pendingActivation ? (
          <WrenActionShelf>
            <WrenButton
              busy={activationPending}
              busyLabel={
                pendingActivation.selectionCommitted
                  ? "Finishing secure access…"
                  : "Finishing account setup…"
              }
              label={
                pendingActivation.selectionCommitted
                  ? "Finish secure access"
                  : pendingActivation.reconcileFirst
                    ? "Finish secure setup"
                    : "Select new account"
              }
              onPress={retryPendingActivation}
            />
          </WrenActionShelf>
        ) : undefined
      }
      backDisabled={activeFlow !== undefined || activationPending}
      backLabel="Accounts"
      onBack={leave}
      title="Add account"
    >
      {navigationPending ? (
        <WrenNotice
          message="Account selected. Wallet will open when Wren is active."
          tone="pending"
          title="Opening Wallet"
        />
      ) : pendingActivation ? null : (
        <>
          {recoverableVaultId ? (
            <View style={styles.retry}>
              <WrenNotice
                message="A wallet was saved securely, but setup stopped. Finish it before creating or importing another local wallet."
                tone="warning"
                title="Finish wallet setup"
              />
              <WrenButton
                busy={activeFlow === "recover-interrupted"}
                busyLabel="Opening secure setup…"
                label="Continue wallet setup"
                onPress={() => void beginNativeFlow("recover-interrupted")}
              />
            </View>
          ) : null}
          <View style={styles.localStatus}>
            {vault.phase === "starting" ? (
              <WrenNotice
                message="Checking secure storage and authentication."
                tone="pending"
                title="Checking local wallet support"
              />
            ) : vault.phase === "error" ? (
              <View style={styles.retry}>
                <WrenNotice
                  message="Watch address remains available."
                  tone="warning"
                  title="Secure storage status could not be checked"
                />
                <WrenButton
                  label="Try again"
                  onPress={vault.refresh}
                  variant="secondary"
                />
              </View>
            ) : !localSecretsAvailable ? (
              <WrenNotice
                message="Watch address remains available."
                tone="warning"
                title="Local wallets are unavailable"
              />
            ) : null}
          </View>

          <AccountSetupGroup title="Create new">
            <AccountSetupOption
              disabled={
                activeFlow !== undefined ||
                !localSecretsAvailable ||
                Boolean(recoverableVaultId)
              }
              icon="wallet"
              onPress={() => void beginNativeFlow("create-seed")}
              subtitle="Create a new 12-word wallet on this device."
              title="Recovery phrase"
              working={activeFlow === "create-seed"}
            />
            <AccountSetupOption
              disabled={
                activeFlow !== undefined ||
                !localSecretsAvailable ||
                Boolean(recoverableVaultId)
              }
              icon="key"
              last
              onPress={() => void beginNativeFlow("create-key")}
              subtitle="Create one standalone account on this device."
              title="Private key"
              working={activeFlow === "create-key"}
            />
          </AccountSetupGroup>

          <AccountSetupGroup title="Import existing">
            <AccountSetupOption
              disabled={
                activeFlow !== undefined ||
                !localSecretsAvailable ||
                Boolean(recoverableVaultId)
              }
              icon="receive"
              onPress={() => void beginNativeFlow("import-seed")}
              subtitle="Use an existing recovery phrase."
              title="Recovery phrase"
              working={activeFlow === "import-seed"}
            />
            <AccountSetupOption
              disabled={
                activeFlow !== undefined ||
                !localSecretsAvailable ||
                Boolean(recoverableVaultId)
              }
              icon="key"
              onPress={() => void beginNativeFlow("import-key")}
              subtitle="Import one private key."
              title="Private key"
              working={activeFlow === "import-key"}
            />
            <AccountSetupOption
              disabled={
                activeFlow !== undefined ||
                !keystoreImportAvailable ||
                Boolean(recoverableVaultId)
              }
              icon="receive"
              last
              onPress={() => void beginNativeFlow("import-keystore")}
              subtitle={
                keystoreImportAvailable
                  ? "Choose an encrypted Web3 V3 JSON file in a protected native flow."
                  : "Encrypted JSON import is unavailable in this build."
              }
              title="Encrypted keystore"
              working={activeFlow === "import-keystore"}
            />
          </AccountSetupGroup>

          <AccountSetupGroup title="Watch-only">
            <AccountSetupOption
              disabled={activeFlow !== undefined}
              icon="eye"
              last
              onPress={() => navigateOnce("/accounts/add-watch")}
              subtitle="Track balances and activity without signing."
              title="Watch account"
            />
          </AccountSetupGroup>
        </>
      )}

      {error ? (
        <View style={styles.retry}>
          <WrenNotice
            message={error}
            tone="danger"
            title={
              pendingActivation
                ? "Finish account setup"
                : "Account setup failed"
            }
          />
          {retryFlow && !pendingActivation ? (
            <View
              style={[
                styles.retryActions,
                stackRetryActions && styles.retryActionsStacked,
              ]}
            >
              <WrenButton
                label="Try again"
                onPress={retryOrdinaryFailure}
                style={stackRetryActions ? undefined : styles.retryAction}
              />
              <WrenButton
                label="Dismiss"
                onPress={dismissOrdinaryFailure}
                variant="secondary"
                style={stackRetryActions ? undefined : styles.retryAction}
              />
            </View>
          ) : null}
        </View>
      ) : null}
    </WrenScreen>
  );
}

const styles = StyleSheet.create({
  localStatus: { gap: wrenSpace[2] },
  retry: { gap: wrenSpace[2] },
  retryAction: { flex: 1 },
  retryActions: { flexDirection: "row", gap: wrenSpace[2] },
  retryActionsStacked: { flexDirection: "column" },
});
