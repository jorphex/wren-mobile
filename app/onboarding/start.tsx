import { useRouter } from "expo-router";
import { useSQLiteContext } from "expo-sqlite";
import { useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import { completeProductOnboarding } from "../../src/application/productOnboarding";
import { WrenButton } from "../../src/components/WrenButton";
import { WrenListRow } from "../../src/components/WrenListRow";
import { WrenScreen } from "../../src/components/WrenScreen";
import { wrenColors, wrenSpace, wrenTextStyles } from "../../src/design/wren";

export default function OnboardingStartScreen() {
  const database = useSQLiteContext();
  const router = useRouter();
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const finish = async (addWatchAccount: boolean) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError(undefined);
    try {
      await completeProductOnboarding(database, {
        entryTarget: addWatchAccount ? "add-watch" : "wallet",
      });
    } catch {
      setError("Setup could not be completed. Try again.");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };

  return (
    <WrenScreen
      backDisabled={busy}
      backLabel="Recovery"
      onBack={() => router.back()}
      subtitle="Add a Watch account now, or continue without one."
      title="Start with Wren"
    >
      <View style={styles.unavailable}>
        <Text accessibilityRole="header" style={styles.label}>
          Local wallet
        </Text>
        <WrenListRow
          disabled
          divided={false}
          subtitle="Disabled in this build."
          title="Create with a recovery phrase"
        />
        <WrenListRow
          disabled
          divided={false}
          subtitle="Disabled in this build."
          title="Import a recovery phrase or private key"
        />
      </View>
      <View style={styles.watch}>
        <Text accessibilityRole="header" style={styles.label}>
          Watch account
        </Text>
        <WrenButton
          busy={busy}
          busyLabel="Opening Watch account…"
          label="Add Watch account"
          onPress={() => void finish(true)}
        />
      </View>
      {error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      ) : null}
      <WrenButton
        disabled={busy}
        label="Continue without an account"
        onPress={() => void finish(false)}
        variant="secondary"
      />
    </WrenScreen>
  );
}

const styles = StyleSheet.create({
  error: { ...wrenTextStyles.small, color: wrenColors.danger },
  label: { ...wrenTextStyles.small, color: wrenColors.textSecondary },
  unavailable: { gap: wrenSpace[1] },
  watch: { gap: wrenSpace[3] },
});
