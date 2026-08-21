import { useRouter } from "expo-router";
import { useSQLiteContext } from "expo-sqlite";
import { useRef, useState } from "react";
import { StyleSheet, Text } from "react-native";

import { saveWatchOnlyAccount } from "../../src/adapters/sqlite/watchOnlyAccounts";
import { notifyAccountRegistryChanged } from "../../src/application/accountRegistry";
import { OnboardingSettlement } from "../../src/application/onboardingSettlement";
import { completeProductOnboarding } from "../../src/application/productOnboarding";
import { WrenButton } from "../../src/components/WrenButton";
import { WrenInput } from "../../src/components/WrenInput";
import { WrenScreen } from "../../src/components/WrenScreen";
import { wrenColors, wrenTextStyles } from "../../src/design/wren";
import { createWatchOnlyAccount } from "../../src/domain/account";
import {
  canonicalizeAccountLabel,
  MAX_ACCOUNT_LABEL_LENGTH,
} from "../../src/domain/accountProfile";

export default function OnboardingWatchScreen() {
  const database = useSQLiteContext();
  const router = useRouter();
  const [onboardingSettlement] = useState(
    () =>
      new OnboardingSettlement(() =>
        completeProductOnboarding(database).then(() => undefined),
      ),
  );
  const pending = useRef(false);
  const [address, setAddress] = useState("");
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const [fieldError, setFieldError] = useState<string>();
  const [message, setMessage] = useState<string>();
  const [notice, setNotice] = useState<string>();

  const finish = async () => {
    if (pending.current) return;
    let account;
    let canonicalLabel: string;
    try {
      account = createWatchOnlyAccount(address);
      canonicalLabel = canonicalizeAccountLabel(label);
    } catch {
      setFieldError("Check the label and EVM address.");
      setMessage("Enter a label and a valid EVM address.");
      return;
    }
    pending.current = true;
    setBusy(true);
    setFieldError(undefined);
    setMessage(undefined);
    setNotice(undefined);
    try {
      const outcome = await onboardingSettlement.begin(async () => {
        await saveWatchOnlyAccount(database, account, canonicalLabel);
        notifyAccountRegistryChanged();
        return true;
      });
      if (outcome === "pending-completion") {
        setNotice("Account is ready. Finish setup to continue.");
      }
    } catch {
      setMessage("The Watch account could not be saved. Try again.");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };

  return (
    <WrenScreen
      backDisabled={busy}
      backLabel="Start with Wren"
      keyboardShouldPersistTaps="handled"
      onBack={() => router.back()}
      subtitle="Watch an EVM address without signing."
      title="Watch account"
    >
      <WrenInput
        autoCapitalize="words"
        autoCorrect
        editable={!busy && !onboardingSettlement.pendingCompletion}
        label="Label"
        maxLength={MAX_ACCOUNT_LABEL_LENGTH}
        onChangeText={(value) => {
          setLabel(value);
          setFieldError(undefined);
          setMessage(undefined);
        }}
        placeholder="Treasury"
        value={label}
      />
      <WrenInput
        autoCapitalize="none"
        autoCorrect={false}
        editable={!busy && !onboardingSettlement.pendingCompletion}
        {...(fieldError === undefined ? {} : { error: fieldError })}
        label="EVM address"
        maxLength={255}
        onChangeText={(value) => {
          setAddress(value);
          setFieldError(undefined);
          setMessage(undefined);
        }}
        placeholder="0x…"
        spellCheck={false}
        value={address}
      />
      {notice ? (
        <Text accessibilityLiveRegion="polite" style={styles.notice}>
          {notice}
        </Text>
      ) : null}
      {message ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {message}
        </Text>
      ) : null}
      <Text style={styles.note}>This account cannot sign transactions.</Text>
      <WrenButton
        busy={busy}
        busyLabel="Adding Watch account…"
        label={
          onboardingSettlement.pendingCompletion
            ? "Finish Watch setup"
            : "Add Watch account"
        }
        onPress={() => void finish()}
      />
    </WrenScreen>
  );
}

const styles = StyleSheet.create({
  error: { ...wrenTextStyles.small, color: wrenColors.danger },
  notice: { ...wrenTextStyles.small, color: wrenColors.warning },
  note: { ...wrenTextStyles.small, color: wrenColors.textSecondary },
});
