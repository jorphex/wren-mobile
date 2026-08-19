import { useRouter } from "expo-router";
import { useSQLiteContext } from "expo-sqlite";
import { useRef, useState } from "react";
import { StyleSheet, Text } from "react-native";

import { saveWatchOnlyAccount } from "../../src/adapters/sqlite/watchOnlyAccounts";
import { notifyAccountRegistryChanged } from "../../src/application/accountRegistry";
import { WrenButton } from "../../src/components/WrenButton";
import { WrenInput } from "../../src/components/WrenInput";
import { WrenScreen } from "../../src/components/WrenScreen";
import { wrenColors, wrenTextStyles } from "../../src/design/wren";
import { createWatchOnlyAccount } from "../../src/domain/account";

export default function AddWatchAccountScreen() {
  const database = useSQLiteContext();
  const router = useRouter();
  const operationPending = useRef(false);
  const [address, setAddress] = useState("");
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string>();

  const leave = () => {
    if (router.canGoBack()) router.back();
    else router.replace("/accounts/add");
  };

  const addWatchAccount = async () => {
    if (operationPending.current) return;
    operationPending.current = true;
    setAdding(true);
    setError(undefined);
    try {
      const account = createWatchOnlyAccount(address);
      await saveWatchOnlyAccount(database, account);
      notifyAccountRegistryChanged();
      router.replace("/accounts");
    } catch {
      setError("Enter a valid EVM address.");
    } finally {
      operationPending.current = false;
      setAdding(false);
    }
  };

  return (
    <WrenScreen
      backDisabled={adding}
      backLabel="Add account"
      keyboardShouldPersistTaps="handled"
      onBack={leave}
      subtitle="Track an EVM address without signing."
      title="Watch address"
    >
      <WrenInput
        autoCapitalize="none"
        autoCorrect={false}
        editable={!adding}
        {...(error === undefined ? {} : { error })}
        label="EVM address"
        onChangeText={(value) => {
          setAddress(value);
          setError(undefined);
        }}
        placeholder="0x…"
        spellCheck={false}
        value={address}
      />
      <WrenButton
        busy={adding}
        busyLabel="Adding watch account…"
        label="Add watch account"
        onPress={() => void addWatchAccount()}
      />
      <Text style={styles.note}>This account cannot sign transactions.</Text>
    </WrenScreen>
  );
}

const styles = StyleSheet.create({
  note: {
    ...wrenTextStyles.caption,
    color: wrenColors.textMuted,
  },
});
