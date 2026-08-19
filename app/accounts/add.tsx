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
import { WrenIcon, type WrenIconName } from "../../src/components/WrenIcon";
import { WrenListRow } from "../../src/components/WrenListRow";
import { WrenScreen } from "../../src/components/WrenScreen";
import { wrenColors, wrenSpace, wrenTextStyles } from "../../src/design/wren";

type NativeAccountFlow = "create" | "mnemonic" | "private-key";

export default function AddAccountScreen() {
  const database = useSQLiteContext();
  const router = useRouter();
  const operationPending = useRef(false);
  const [activeFlow, setActiveFlow] = useState<NativeAccountFlow>();
  const [error, setError] = useState<string>();

  const leave = () => {
    if (router.canGoBack()) router.back();
    else router.replace("/accounts");
  };

  const beginNativeFlow = async (flow: NativeAccountFlow) => {
    if (operationPending.current) return;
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
        <AccountTypeRow
          disabled={activeFlow !== undefined}
          icon="wallet"
          label="New recovery phrase"
          onPress={() => void beginNativeFlow("create")}
          subtitle="Create a new wallet on this device."
          working={activeFlow === "create"}
        />
        <AccountTypeRow
          disabled={activeFlow !== undefined}
          icon="receive"
          label="Import recovery phrase"
          onPress={() => void beginNativeFlow("mnemonic")}
          subtitle="Use an existing recovery phrase."
          working={activeFlow === "mnemonic"}
        />
        <AccountTypeRow
          disabled={activeFlow !== undefined}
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
          label="Watch address"
          onPress={() => router.push("/accounts/add-watch")}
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
});
