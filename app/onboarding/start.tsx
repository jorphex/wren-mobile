import { useFocusEffect, useRouter } from "expo-router";
import { useSQLiteContext } from "expo-sqlite";
import { useCallback, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import {
  createSeedAccount,
  importMnemonicAccount,
  importPrivateKeyAccount,
} from "../../src/application/nativeSecretAccounts";
import { completeProductOnboarding } from "../../src/application/productOnboarding";
import { OnboardingSettlement } from "../../src/application/onboardingSettlement";
import { readAccountRegistry } from "../../src/application/accountRegistry";
import { useVaultLifecycle } from "../../src/application/useVaultLifecycle";
import { WrenButton } from "../../src/components/WrenButton";
import { WrenListRow } from "../../src/components/WrenListRow";
import { WrenScreen } from "../../src/components/WrenScreen";
import { useSingleNavigation } from "../../src/components/useSingleNavigation";
import { wrenColors, wrenSpace, wrenTextStyles } from "../../src/design/wren";

export default function OnboardingStartScreen() {
  const database = useSQLiteContext();
  const router = useRouter();
  const navigateOnce = useSingleNavigation();
  const vault = useVaultLifecycle(database);
  const pending = useRef(false);
  const [onboardingSettlement] = useState(
    () =>
      new OnboardingSettlement(() =>
        completeProductOnboarding(database).then(() => undefined),
      ),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [showMoreOptions, setShowMoreOptions] = useState(false);
  const [activeFlow, setActiveFlow] = useState<
    "create" | "mnemonic" | "private-key"
  >();
  const [existingAdmission, setExistingAdmission] = useState<
    "checking" | "none" | "present" | "error"
  >("checking");
  const localSecretsAvailable =
    vault.phase === "ready" && vault.status.canStoreSecrets;
  const admissionPending =
    existingAdmission === "present" || onboardingSettlement.pendingCompletion;

  useFocusEffect(
    useCallback(() => {
      let active = true;
      setExistingAdmission("checking");
      void readAccountRegistry(database)
        .then((registry) => {
          if (!active) return;
          if (registry.accounts.length === 0) {
            setExistingAdmission("none");
            return;
          }
          onboardingSettlement.resumePendingAdmission();
          setExistingAdmission("present");
        })
        .catch(() => {
          if (active) setExistingAdmission("error");
        });
      return () => {
        active = false;
      };
    }, [database, onboardingSettlement]),
  );

  const finishWithoutAccount = async () => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      await completeProductOnboarding(database, {
        entryTarget: "wallet",
      });
    } catch {
      setError("Setup could not be completed. Try again.");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };

  const finishWithLocalAccount = async (
    flow: "create" | "mnemonic" | "private-key",
  ) => {
    if (pending.current || !localSecretsAvailable) return;
    pending.current = true;
    setBusy(true);
    setActiveFlow(flow);
    setError(undefined);
    setNotice(undefined);
    try {
      const outcome = await onboardingSettlement.begin(async () => {
        const result =
          flow === "create"
            ? await createSeedAccount(database, 12)
            : flow === "mnemonic"
              ? await importMnemonicAccount(database)
              : await importPrivateKeyAccount(database);
        return result.outcome === "admitted";
      });
      if (outcome === "pending-completion") {
        setNotice("Account is ready. Finish setup to continue.");
      }
    } catch {
      setError("Wallet setup could not be completed. Try again.");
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
      if (
        (await onboardingSettlement.retryCompletion()) === "pending-completion"
      ) {
        setNotice("Account is ready. Finish setup to continue.");
      }
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };

  return (
    <WrenScreen
      backDisabled={busy}
      backLabel="About recovery"
      onBack={() => router.back()}
      subtitle="Create or import a wallet, watch an address, or continue without one."
      title="Start with Wren"
    >
      {existingAdmission === "checking" ? (
        <Text accessibilityLiveRegion="polite" style={styles.unavailable}>
          Checking for existing accounts…
        </Text>
      ) : existingAdmission === "error" ? (
        <Text accessibilityRole="alert" style={styles.unavailable}>
          Couldn’t check existing accounts. Try restarting Wren.
        </Text>
      ) : null}
      {admissionPending ? (
        <WrenButton
          busy={busy}
          busyLabel="Finishing setup…"
          label="Finish account setup"
          onPress={() => void finishAdmittedAccount()}
        />
      ) : (
        <>
          <View style={styles.local}>
            <Text accessibilityRole="header" style={styles.label}>
              Local wallet
            </Text>
            {vault.phase === "starting" ? (
              <Text accessibilityLiveRegion="polite" style={styles.unavailable}>
                Checking secure storage and authentication…
              </Text>
            ) : vault.phase === "error" ? (
              <View style={styles.retry}>
                <Text accessibilityRole="alert" style={styles.unavailable}>
                  Local wallet options could not be checked. You can still add a
                  Watch account or start without one.
                </Text>
                <WrenButton
                  label="Try again"
                  onPress={vault.refresh}
                  variant="secondary"
                />
              </View>
            ) : !localSecretsAvailable ? (
              <Text style={styles.unavailable}>
                Local wallets aren’t available in this build or on this device.
                You can still add a Watch account or continue without one.
              </Text>
            ) : null}
            <Text style={styles.optionNote}>
              Generate a new 12-word recovery phrase on this device.
            </Text>
            <WrenButton
              busy={activeFlow === "create"}
              busyLabel="Creating wallet…"
              disabled={
                busy || !localSecretsAvailable || existingAdmission !== "none"
              }
              label="Create wallet"
              onPress={() => void finishWithLocalAccount("create")}
            />
          </View>
          <WrenButton
            disabled={busy || existingAdmission !== "none"}
            label={showMoreOptions ? "Fewer options" : "More options"}
            onPress={() => setShowMoreOptions((current) => !current)}
            variant="secondary"
          />
        </>
      )}
      {!admissionPending && showMoreOptions ? (
        <>
          <View style={styles.local}>
            <Text accessibilityRole="header" style={styles.label}>
              Import
            </Text>
            <WrenListRow
              disabled={
                busy || !localSecretsAvailable || existingAdmission !== "none"
              }
              divided={false}
              onPress={() => void finishWithLocalAccount("mnemonic")}
              subtitle="Use an existing recovery phrase."
              title={
                activeFlow === "mnemonic"
                  ? "Importing recovery phrase…"
                  : "Import recovery phrase"
              }
            />
            <WrenListRow
              disabled={
                busy || !localSecretsAvailable || existingAdmission !== "none"
              }
              divided={false}
              onPress={() => void finishWithLocalAccount("private-key")}
              subtitle="Import one EVM private key."
              title={
                activeFlow === "private-key"
                  ? "Importing private key…"
                  : "Import private key"
              }
            />
          </View>
          <View style={styles.watch}>
            <Text accessibilityRole="header" style={styles.label}>
              Watch account
            </Text>
            <WrenButton
              busy={busy}
              disabled={busy || existingAdmission !== "none"}
              busyLabel="Opening Watch account…"
              label="Add Watch account"
              onPress={() => navigateOnce("/onboarding/watch")}
            />
          </View>
          <WrenButton
            disabled={busy || existingAdmission !== "none"}
            label="Continue without an account"
            onPress={() => void finishWithoutAccount()}
            variant="secondary"
          />
        </>
      ) : null}
      {notice ? (
        <Text accessibilityLiveRegion="polite" style={styles.notice}>
          {notice}
        </Text>
      ) : null}
      {error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      ) : null}
    </WrenScreen>
  );
}

const styles = StyleSheet.create({
  error: { ...wrenTextStyles.small, color: wrenColors.danger },
  label: { ...wrenTextStyles.small, color: wrenColors.textSecondary },
  local: { gap: wrenSpace[1] },
  notice: { ...wrenTextStyles.small, color: wrenColors.warning },
  optionNote: { ...wrenTextStyles.small, color: wrenColors.textSecondary },
  retry: { gap: wrenSpace[2] },
  unavailable: { ...wrenTextStyles.small, color: wrenColors.warning },
  watch: { gap: wrenSpace[3] },
});
