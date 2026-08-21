import { useRouter } from "expo-router";
import { useSQLiteContext } from "expo-sqlite";
import { useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import {
  createPrivateKeyAccount,
  createSeedAccount,
  importMnemonicAccount,
  importPrivateKeyAccount,
} from "../../src/application/nativeSecretAccounts";
import { nativeSecretFlowFailureMessage } from "../../src/application/nativeSecretFlowPresentation";
import { useVaultLifecycle } from "../../src/application/useVaultLifecycle";
import {
  AccountSetupGroup,
  AccountSetupOption,
} from "../../src/components/accounts/AccountSetupOptions";
import { WrenButton } from "../../src/components/WrenButton";
import { WrenScreen } from "../../src/components/WrenScreen";
import { useSingleNavigation } from "../../src/components/useSingleNavigation";
import { wrenColors, wrenSpace, wrenTextStyles } from "../../src/design/wren";

type NativeAccountFlow =
  "create-seed" | "create-key" | "import-seed" | "import-key";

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

  const leave = () => {
    if (router.canGoBack()) router.back();
    else router.replace("/accounts");
  };

  const beginNativeFlow = async (flow: NativeAccountFlow) => {
    if (operationPending.current || !localSecretsAvailable) return;
    operationPending.current = true;
    setActiveFlow(flow);
    setError(undefined);
    try {
      const result =
        flow === "create-seed"
          ? await createSeedAccount(database, 12)
          : flow === "create-key"
            ? await createPrivateKeyAccount(database)
            : flow === "import-seed"
              ? await importMnemonicAccount(database)
              : await importPrivateKeyAccount(database);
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
      <View style={styles.localStatus}>
        {vault.phase === "starting" ? (
          <Text accessibilityLiveRegion="polite" style={styles.unavailable}>
            Checking secure storage and authentication…
          </Text>
        ) : vault.phase === "error" ? (
          <View>
            <Text accessibilityRole="alert" style={styles.unavailable}>
              Secure storage status could not be checked. Watch address remains
              available.
            </Text>
            <WrenButton
              label="Try again"
              onPress={vault.refresh}
              variant="secondary"
            />
          </View>
        ) : !localSecretsAvailable ? (
          <Text style={styles.unavailable}>
            Local secret options are unavailable in this build or on this
            device. Secure storage and authentication qualification is
            incomplete. Watch address remains available.
          </Text>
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
          last
          onPress={() => void beginNativeFlow("import-key")}
          subtitle="Import one private key."
          title="Private key"
          working={activeFlow === "import-key"}
        />
      </AccountSetupGroup>

      <AccountSetupGroup title="Watch-only">
        <AccountSetupOption
          disabled={activeFlow !== undefined}
          icon="eye"
          last
          onPress={() => navigateOnce("/accounts/add-watch")}
          subtitle="Follow balances and activity without signing access."
          title="Watch account"
        />
      </AccountSetupGroup>

      {error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      ) : null}
    </WrenScreen>
  );
}

const styles = StyleSheet.create({
  localStatus: { gap: wrenSpace[2] },
  error: {
    ...wrenTextStyles.small,
    color: wrenColors.danger,
  },
  unavailable: {
    ...wrenTextStyles.small,
    color: wrenColors.warning,
    marginBottom: wrenSpace[2],
  },
});
