import { useFocusEffect, useNavigation, useRouter } from "expo-router";
import { useSQLiteContext } from "expo-sqlite";
import { useCallback, useEffect, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import {
  createPrivateKeyAccount,
  createSeedAccount,
  importKeystoreAccount,
  importMnemonicAccount,
  importPrivateKeyAccount,
  NativeSecretAccountSettlementPendingError,
  recoverInterruptedSecretAccount,
} from "../../src/application/nativeSecretAccounts";
import { completeOnboardingAfterVaultReconciliation } from "../../src/application/onboardingVaultGuard";
import { OnboardingSettlement } from "../../src/application/onboardingSettlement";
import { readAccountRegistry } from "../../src/application/accountRegistry";
import { nativeSecretFlowFailureMessage } from "../../src/application/nativeSecretFlowPresentation";
import { useVaultLifecycle } from "../../src/application/useVaultLifecycle";
import {
  AccountSetupGroup,
  AccountSetupOption,
} from "../../src/components/accounts/AccountSetupOptions";
import { WrenButton } from "../../src/components/WrenButton";
import { WrenNotice } from "../../src/components/WrenNotice";
import { WrenScreen } from "../../src/components/WrenScreen";
import { useSingleNavigation } from "../../src/components/useSingleNavigation";
import { wrenColors, wrenSpace, wrenTextStyles } from "../../src/design/wren";

type NativeAccountFlow =
  | "create-seed"
  | "create-key"
  | "import-seed"
  | "import-key"
  | "import-keystore";

export default function OnboardingStartScreen() {
  const database = useSQLiteContext();
  const navigation = useNavigation();
  const router = useRouter();
  const navigateOnce = useSingleNavigation();
  const vault = useVaultLifecycle(database);
  const pending = useRef(false);
  const allowNavigation = useRef(false);
  const [onboardingSettlement] = useState(
    () =>
      new OnboardingSettlement(() =>
        completeOnboardingAfterVaultReconciliation(database),
      ),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [activeFlow, setActiveFlow] = useState<NativeAccountFlow>();
  const [existingAdmission, setExistingAdmission] = useState<
    "checking" | "none" | "present" | "error"
  >("checking");
  const registryGeneration = useRef(0);
  const localSecretsAvailable =
    vault.phase === "ready" && vault.status.canStoreSecrets;
  const keystoreImportAvailable =
    localSecretsAvailable && vault.status.canImportKeystore;
  const admissionPending =
    existingAdmission === "present" || onboardingSettlement.pendingCompletion;
  const recoverableVaultId =
    vault.phase === "ready" ? vault.recoverableVaultIds[0] : undefined;

  useEffect(
    () =>
      navigation.addListener("beforeRemove", (event) => {
        if ((pending.current || busy) && !allowNavigation.current) {
          event.preventDefault();
        }
      }),
    [busy, navigation],
  );

  const checkExistingAdmission = useCallback(() => {
    registryGeneration.current += 1;
    const generation = registryGeneration.current;
    setExistingAdmission("checking");
    void readAccountRegistry(database)
      .then((registry) => {
        if (registryGeneration.current !== generation) return;
        if (registry.accounts.length === 0) {
          setExistingAdmission("none");
          return;
        }
        onboardingSettlement.resumePendingAdmission();
        setExistingAdmission("present");
      })
      .catch(() => {
        if (registryGeneration.current === generation) {
          setExistingAdmission("error");
        }
      });
  }, [database, onboardingSettlement]);

  useFocusEffect(
    useCallback(() => {
      checkExistingAdmission();
      return () => {
        registryGeneration.current += 1;
      };
    }, [checkExistingAdmission]),
  );

  const finishWithoutAccount = async () => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      await completeOnboardingAfterVaultReconciliation(database);
      allowNavigation.current = true;
    } catch {
      setError("Could not finish setup. Try again.");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };

  const finishWithLocalAccount = async (flow: NativeAccountFlow) => {
    if (pending.current || !localSecretsAvailable) return;
    pending.current = true;
    setBusy(true);
    setActiveFlow(flow);
    setError(undefined);
    setNotice(undefined);
    try {
      const outcome = await onboardingSettlement.begin(async () => {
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
        return result.outcome === "admitted";
      });
      if (outcome === "completed") allowNavigation.current = true;
      if (outcome === "pending-completion") {
        setNotice("Account is ready. Finish setup to continue.");
      }
    } catch (cause) {
      if (cause instanceof NativeSecretAccountSettlementPendingError) {
        onboardingSettlement.resumePendingAdmission();
        setExistingAdmission("present");
        setNotice("Account saved. Finish setup to continue.");
      } else {
        setError(nativeSecretFlowFailureMessage(cause));
      }
    } finally {
      pending.current = false;
      setBusy(false);
      setActiveFlow(undefined);
    }
  };

  const finishAdmittedAccount = async () => {
    if (pending.current || !onboardingSettlement.pendingCompletion) return;
    pending.current = true;
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      const outcome = await onboardingSettlement.retryCompletion();
      if (outcome === "completed") allowNavigation.current = true;
      if (outcome === "pending-completion") {
        setNotice("Account is ready. Finish setup to continue.");
      }
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };

  const finishRecoverableAccount = async () => {
    if (pending.current || !recoverableVaultId) return;
    pending.current = true;
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      const outcome = await onboardingSettlement.recoverBeforeCompletion(
        async () => {
          const result = await recoverInterruptedSecretAccount(
            database,
            recoverableVaultId,
          );
          return result.outcome === "admitted";
        },
      );
      if (outcome === "completed") allowNavigation.current = true;
      if (outcome === "pending-completion") {
        setNotice("Account is ready. Finish setup to continue.");
      }
    } catch (cause) {
      if (cause instanceof NativeSecretAccountSettlementPendingError) {
        onboardingSettlement.resumePendingAdmission();
        setExistingAdmission("present");
        setNotice("Account saved. Finish setup to continue.");
      } else {
        setError(nativeSecretFlowFailureMessage(cause));
      }
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };

  return (
    <WrenScreen
      backDisabled={busy}
      backLabel="Welcome"
      onBack={() => {
        if (router.canGoBack()) router.back();
        else router.replace("/onboarding");
      }}
      subtitle="Choose how to begin. You can add more accounts later."
      title="Add your first account"
    >
      {existingAdmission === "checking" ? (
        <Text accessibilityLiveRegion="polite" style={styles.unavailable}>
          Checking saved accounts…
        </Text>
      ) : existingAdmission === "error" ? (
        <View style={styles.retry}>
          <Text accessibilityRole="alert" style={styles.unavailable}>
            Could not check existing accounts.
          </Text>
          <WrenButton
            label="Try again"
            onPress={checkExistingAdmission}
            variant="secondary"
          />
        </View>
      ) : null}
      {recoverableVaultId ? (
        <View style={styles.retry}>
          <WrenNotice
            message="A wallet was saved securely, but setup stopped. Continue its secure setup to avoid creating another wallet."
            tone="warning"
            title="Finish wallet setup"
          />
          <WrenButton
            busy={busy}
            busyLabel="Opening secure setup…"
            label="Continue wallet setup"
            onPress={() => void finishRecoverableAccount()}
          />
        </View>
      ) : admissionPending ? (
        <WrenButton
          busy={busy}
          busyLabel="Finishing setup…"
          label="Finish account setup"
          onPress={() => void finishAdmittedAccount()}
        />
      ) : (
        <>
          <View style={styles.localStatus}>
            {vault.phase === "starting" ? (
              <WrenNotice
                message="Checking secure storage…"
                tone="pending"
                title="Checking local wallet support"
              />
            ) : vault.phase === "error" ? (
              <View style={styles.retry}>
                <WrenNotice
                  message="Try the secure storage check again before choosing how to continue."
                  tone="warning"
                  title="Could not check local wallet support"
                />
                <WrenButton
                  label="Try again"
                  onPress={vault.refresh}
                  variant="secondary"
                />
              </View>
            ) : !localSecretsAvailable ? (
              <WrenNotice
                message="You can still add a watch account or continue without one."
                tone="warning"
                title="Local wallets are not available"
              />
            ) : null}
          </View>

          <AccountSetupGroup title="Create new">
            <AccountSetupOption
              disabled={
                busy || !localSecretsAvailable || existingAdmission !== "none"
              }
              icon="wallet"
              onPress={() => void finishWithLocalAccount("create-seed")}
              subtitle="Create a new 12-word wallet on this device."
              title="Recovery phrase"
              working={activeFlow === "create-seed"}
            />
            <AccountSetupOption
              disabled={
                busy || !localSecretsAvailable || existingAdmission !== "none"
              }
              icon="key"
              last
              onPress={() => void finishWithLocalAccount("create-key")}
              subtitle="Create one standalone account on this device."
              title="Private key"
              working={activeFlow === "create-key"}
            />
          </AccountSetupGroup>

          <AccountSetupGroup title="Import existing">
            <AccountSetupOption
              disabled={
                busy || !localSecretsAvailable || existingAdmission !== "none"
              }
              icon="receive"
              onPress={() => void finishWithLocalAccount("import-seed")}
              subtitle="Use an existing recovery phrase."
              title="Recovery phrase"
              working={activeFlow === "import-seed"}
            />
            <AccountSetupOption
              disabled={
                busy || !localSecretsAvailable || existingAdmission !== "none"
              }
              icon="key"
              onPress={() => void finishWithLocalAccount("import-key")}
              subtitle="Import one private key."
              title="Private key"
              working={activeFlow === "import-key"}
            />
            <AccountSetupOption
              disabled={
                busy || !keystoreImportAvailable || existingAdmission !== "none"
              }
              icon="receive"
              last
              onPress={() => void finishWithLocalAccount("import-keystore")}
              subtitle={
                keystoreImportAvailable
                  ? "Choose an encrypted Web3 V3 JSON file. Wren imports it in a secure system flow."
                  : "Encrypted JSON import is not available in this build."
              }
              title="Encrypted keystore"
              working={activeFlow === "import-keystore"}
            />
          </AccountSetupGroup>

          <AccountSetupGroup title="Watch-only">
            <AccountSetupOption
              disabled={
                busy || existingAdmission !== "none" || vault.phase !== "ready"
              }
              icon="eye"
              last
              onPress={() => navigateOnce("/onboarding/watch")}
              subtitle="Track balances and activity without signing."
              title="Watch account"
            />
          </AccountSetupGroup>

          <View style={styles.withoutAccount}>
            <WrenButton
              disabled={
                busy || existingAdmission !== "none" || vault.phase !== "ready"
              }
              label="Continue without an account"
              onPress={() => void finishWithoutAccount()}
              variant="secondary"
            />
            <Text style={styles.withoutAccountNote}>
              You can add an account later from Control.
            </Text>
          </View>
        </>
      )}
      {notice ? (
        <WrenNotice
          message={notice}
          tone="pending"
          title="Setup is still in progress"
        />
      ) : null}
      {error ? (
        <WrenNotice
          message={error}
          tone="danger"
          title="Could not finish account setup"
        />
      ) : null}
    </WrenScreen>
  );
}

const styles = StyleSheet.create({
  localStatus: { gap: wrenSpace[2] },
  retry: { gap: wrenSpace[2] },
  unavailable: { ...wrenTextStyles.small, color: wrenColors.warning },
  withoutAccount: { gap: wrenSpace[2] },
  withoutAccountNote: {
    ...wrenTextStyles.caption,
    color: wrenColors.textMuted,
    textAlign: "center",
  },
});
