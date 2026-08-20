import { useRouter } from "expo-router";
import { useSQLiteContext } from "expo-sqlite";
import type { ReactNode } from "react";
import { useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import {
  createSeedAccount,
  importMnemonicAccount,
  importPrivateKeyAccount,
} from "../../src/application/nativeSecretAccounts";
import { useVaultLifecycle } from "../../src/application/useVaultLifecycle";
import { WrenIcon, type WrenIconName } from "../../src/components/WrenIcon";
import { WrenButton } from "../../src/components/WrenButton";
import { WrenListRow } from "../../src/components/WrenListRow";
import { WrenScreen } from "../../src/components/WrenScreen";
import { useSingleNavigation } from "../../src/components/useSingleNavigation";
import { wrenColors, wrenSpace, wrenTextStyles } from "../../src/design/wren";

type NativeAccountFlow = "create" | "mnemonic" | "private-key";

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
        flow === "create"
          ? await createSeedAccount(database, 12)
          : flow === "mnemonic"
            ? await importMnemonicAccount(database)
            : await importPrivateKeyAccount(database);
      if (result.outcome === "admitted") router.replace("/accounts");
    } catch {
      setError("Account setup could not be completed.");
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
      <AccountTypeGroup label="Local accounts">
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
        <AccountTypeRow
          disabled={activeFlow !== undefined || !localSecretsAvailable}
          icon="wallet"
          label="New recovery phrase"
          onPress={() => void beginNativeFlow("create")}
          subtitle="Create a new wallet on this device."
          working={activeFlow === "create"}
        />
        <AccountTypeRow
          disabled={activeFlow !== undefined || !localSecretsAvailable}
          icon="receive"
          label="Import recovery phrase"
          onPress={() => void beginNativeFlow("mnemonic")}
          subtitle="Use an existing recovery phrase."
          working={activeFlow === "mnemonic"}
        />
        <AccountTypeRow
          disabled={activeFlow !== undefined || !localSecretsAvailable}
          icon="key"
          label="Private key"
          onPress={() => void beginNativeFlow("private-key")}
          subtitle="Import one EVM private key."
          working={activeFlow === "private-key"}
        />
      </AccountTypeGroup>

      <AccountTypeGroup label="Watch-only">
        <AccountTypeRow
          disabled={activeFlow !== undefined}
          icon="account"
          label="Watch account"
          onPress={() => navigateOnce("/accounts/add-watch")}
          subtitle="Track an EVM address without signing."
        />
      </AccountTypeGroup>

      {error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      ) : null}
    </WrenScreen>
  );
}

function AccountTypeGroup({
  children,
  label,
}: Readonly<{ children: ReactNode; label: string }>) {
  return (
    <View style={styles.group}>
      <Text accessibilityRole="header" style={styles.groupLabel}>
        {label}
      </Text>
      <View>{children}</View>
    </View>
  );
}

function AccountTypeRow({
  disabled,
  icon,
  label,
  onPress,
  subtitle,
  working = false,
}: Readonly<{
  disabled: boolean;
  icon: WrenIconName;
  label: string;
  onPress: () => void;
  subtitle: string;
  working?: boolean;
}>) {
  return (
    <WrenListRow
      accessibilityLabel={`${label}, ${subtitle}`}
      disabled={disabled}
      divided={false}
      leading={<WrenIcon color={wrenColors.gold} name={icon} size={20} />}
      onPress={onPress}
      subtitle={subtitle}
      title={label}
      trailing={
        working ? <Text style={styles.working}>Opening…</Text> : undefined
      }
    />
  );
}

const styles = StyleSheet.create({
  group: { gap: wrenSpace[1] },
  groupLabel: {
    ...wrenTextStyles.small,
    color: wrenColors.textSecondary,
  },
  working: {
    ...wrenTextStyles.caption,
    color: wrenColors.textMuted,
  },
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
