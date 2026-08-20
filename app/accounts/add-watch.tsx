import { useRouter } from "expo-router";
import { useSQLiteContext } from "expo-sqlite";
import { useEffect, useRef, useState } from "react";
import { StyleSheet, Text } from "react-native";

import { saveWatchOnlyAccount } from "../../src/adapters/sqlite/watchOnlyAccounts";
import { notifyAccountRegistryChanged } from "../../src/application/accountRegistry";
import { resolveEnsName } from "../../src/application/ensResolution";
import { WrenButton } from "../../src/components/WrenButton";
import { WrenInput } from "../../src/components/WrenInput";
import { WrenScreen } from "../../src/components/WrenScreen";
import { wrenColors, wrenTextStyles } from "../../src/design/wren";
import { createWatchOnlyAccount } from "../../src/domain/account";
import {
  canonicalizeAccountLabel,
  MAX_ACCOUNT_LABEL_LENGTH,
} from "../../src/domain/accountProfile";

export default function AddWatchAccountScreen() {
  const database = useSQLiteContext();
  const router = useRouter();
  const operationPending = useRef(false);
  const [address, setAddress] = useState("");
  const [label, setLabel] = useState("");
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string>();
  const [resolution, setResolution] = useState<string>();
  const resolver = useRef<AbortController | undefined>(undefined);

  useEffect(
    () => () => {
      resolver.current?.abort();
    },
    [],
  );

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
      let account;
      try {
        account = createWatchOnlyAccount(address);
      } catch {
        const controller = new AbortController();
        resolver.current = controller;
        const observation = await resolveEnsName(
          database,
          address,
          controller.signal,
        );
        if (controller.signal.aborted) return;
        setAddress(observation.address);
        if (label.trim().length === 0) setLabel(observation.name);
        setResolution(
          `${observation.name} resolves on Ethereum to ${observation.address}. Review the exact address, then add it.`,
        );
        return;
      }
      await saveWatchOnlyAccount(
        database,
        account,
        canonicalizeAccountLabel(label),
      );
      notifyAccountRegistryChanged();
      router.replace("/accounts");
    } catch {
      setError("Enter a label and a valid EVM address or resolvable ENS name.");
    } finally {
      resolver.current = undefined;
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
      title="Watch account"
    >
      <WrenInput
        autoCapitalize="words"
        autoCorrect
        editable={!adding}
        label="Label"
        maxLength={MAX_ACCOUNT_LABEL_LENGTH}
        onChangeText={(value) => {
          setLabel(value);
          setError(undefined);
        }}
        placeholder="Treasury"
        value={label}
      />
      <WrenInput
        autoCapitalize="none"
        autoCorrect={false}
        editable={!adding}
        {...(error === undefined ? {} : { error })}
        label="EVM address"
        onChangeText={(value) => {
          resolver.current?.abort();
          setAddress(value);
          setError(undefined);
          setResolution(undefined);
        }}
        maxLength={255}
        placeholder="0x… or name.eth"
        spellCheck={false}
        value={address}
      />
      {resolution ? (
        <Text accessibilityLiveRegion="polite" style={styles.resolution}>
          {resolution}
        </Text>
      ) : null}
      <WrenButton
        busy={adding}
        busyLabel="Adding Watch account…"
        label="Add Watch account"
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
  resolution: {
    ...wrenTextStyles.caption,
    color: wrenColors.success,
  },
});
