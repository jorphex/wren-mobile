import { useRouter } from "expo-router";
import { useSQLiteContext } from "expo-sqlite";
import { useRef, useState } from "react";
import { StyleSheet, View } from "react-native";

import {
  createPrivateKeyAccount,
  createSeedAccount,
  importKeystoreAccount,
  importMnemonicAccount,
  importPrivateKeyAccount,
  recoverInterruptedSecretAccount,
} from "../../src/application/nativeSecretAccounts";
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
import { wrenSpace } from "../../src/design/wren";

type NativeAccountFlow =
  | "create-seed"
  | "create-key"
  | "import-seed"
  | "import-key"
  | "import-keystore"
  | "recover-interrupted";

export default function AddAccountScreen() {
  const database = useSQLiteContext();
  const router = useRouter();
  const navigateOnce = useSingleNavigation();
  const vault = useVaultLifecycle(database);
  const operationPending = useRef(false);
  const [activeFlow, setActiveFlow] = useState<NativeAccountFlow>();
  const [error, setError] = useState<string>();
  const localSecretsAvailable =
    vault.phase === "ready" && vault.status.canStoreSecrets;
  const keystoreImportAvailable =
    localSecretsAvailable && vault.status.canImportKeystore;
  const recoverableVaultId =
    vault.phase === "ready" ? vault.recoverableVaultIds[0] : undefined;

  const leave = () => {
    if (router.canGoBack()) router.back();
    else router.replace("/accounts");
  };

  const beginNativeFlow = async (flow: NativeAccountFlow) => {
    if (operationPending.current) return;
    if (flow === "recover-interrupted") {
      if (!recoverableVaultId) return;
    } else if (!localSecretsAvailable) return;
    operationPending.current = true;
    setActiveFlow(flow);
    setError(undefined);
    try {
      if (flow === "recover-interrupted") {
        const vaultId = recoverableVaultId;
        if (!vaultId) return;
        const result = await recoverInterruptedSecretAccount(database, vaultId);
        if (result.outcome === "admitted") router.replace("/accounts");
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
      if (result.outcome === "admitted") router.replace("/accounts");
    } catch (cause) {
      setError(nativeSecretFlowFailureMessage(cause));
    } finally {
      operationPending.current = false;
      setActiveFlow(undefined);
    }
  };

  return (
    <WrenScreen
      backDisabled={activeFlow !== undefined}
      backLabel="Accounts"
      onBack={leave}
      title="Add account"
    >
      {recoverableVaultId ? (
        <View style={styles.retry}>
          <WrenNotice
            message="A wallet was saved securely, but setup stopped. Continue its protected setup before adding another account."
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
      ) : (
        <>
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
              disabled={activeFlow !== undefined || !localSecretsAvailable}
              icon="wallet"
              onPress={() => void beginNativeFlow("create-seed")}
              subtitle="Create a new 12-word wallet on this device."
              title="Recovery phrase"
              working={activeFlow === "create-seed"}
            />
            <AccountSetupOption
              disabled={activeFlow !== undefined || !localSecretsAvailable}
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
              disabled={activeFlow !== undefined || !localSecretsAvailable}
              icon="receive"
              onPress={() => void beginNativeFlow("import-seed")}
              subtitle="Use an existing recovery phrase."
              title="Recovery phrase"
              working={activeFlow === "import-seed"}
            />
            <AccountSetupOption
              disabled={activeFlow !== undefined || !localSecretsAvailable}
              icon="key"
              onPress={() => void beginNativeFlow("import-key")}
              subtitle="Import one private key."
              title="Private key"
              working={activeFlow === "import-key"}
            />
            <AccountSetupOption
              disabled={activeFlow !== undefined || !keystoreImportAvailable}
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
        <WrenNotice
          message={error}
          tone="danger"
          title="Account setup stopped"
        />
      ) : null}
    </WrenScreen>
  );
}

const styles = StyleSheet.create({
  localStatus: { gap: wrenSpace[2] },
  retry: { gap: wrenSpace[2] },
});
