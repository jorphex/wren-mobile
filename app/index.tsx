import { StatusBar } from "expo-status-bar";
import { useSQLiteContext } from "expo-sqlite";
import { useEffect, useMemo, useState } from "react";
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import {
  listWatchOnlyAccounts,
  saveWatchOnlyAccount,
} from "../src/adapters/sqlite/watchOnlyAccounts";
import {
  createWatchOnlyAccount,
  type WatchOnlyAccount,
} from "../src/domain/account";

export default function HomeScreen() {
  const database = useSQLiteContext();
  const [address, setAddress] = useState("");
  const [accounts, setAccounts] = useState<readonly WatchOnlyAccount[]>([]);
  const [error, setError] = useState<string>();
  const walletConnectConfigured = useMemo(
    () => Boolean(process.env.EXPO_PUBLIC_WALLETCONNECT_PROJECT_ID),
    [],
  );

  useEffect(() => {
    let active = true;
    void listWatchOnlyAccounts(database).then((persistedAccounts) => {
      if (active) setAccounts(persistedAccounts);
    });

    return () => {
      active = false;
    };
  }, [database]);

  const addWatchOnlyAccount = async () => {
    try {
      const nextAccount = createWatchOnlyAccount(address);
      await saveWatchOnlyAccount(database, nextAccount);
      setAccounts(await listWatchOnlyAccounts(database));
      setAddress("");
      setError(undefined);
    } catch {
      setError("Enter a valid EVM address.");
    }
  };

  return (
    <SafeAreaView style={styles.safeArea}>
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        style={styles.keyboard}
      >
        <View style={styles.header}>
          <Text style={styles.wordmark}>WREN</Text>
          <Text style={styles.status}>MOBILE FOUNDATION</Text>
        </View>

        <View style={styles.content}>
          <Text style={styles.eyebrow}>WATCH-ONLY MILESTONE</Text>
          <Text style={styles.title}>Review first. Sign later.</Text>
          <Text style={styles.body}>
            This build establishes independent account and WalletConnect
            boundaries. It cannot hold or sign with secret keys.
          </Text>

          <View style={styles.card}>
            <Text style={styles.label}>EVM ADDRESS</Text>
            <TextInput
              autoCapitalize="none"
              autoCorrect={false}
              onChangeText={setAddress}
              placeholder="0x…"
              placeholderTextColor="#716d68"
              spellCheck={false}
              style={styles.input}
              value={address}
            />
            {error ? <Text style={styles.error}>{error}</Text> : null}
            <Pressable
              accessibilityRole="button"
              onPress={addWatchOnlyAccount}
              style={({ pressed }) => [
                styles.button,
                pressed && styles.buttonPressed,
              ]}
            >
              <Text style={styles.buttonText}>ADD WATCH-ONLY ACCOUNT</Text>
            </Pressable>
          </View>

          {accounts.map((account, index) => (
            <View key={account.id} style={styles.accountCard}>
              <Text style={styles.label}>
                {index === 0 ? "ACTIVE ACCOUNT" : "ACCOUNT"}
              </Text>
              <Text selectable style={styles.address}>
                {account.address}
              </Text>
              <Text style={styles.readOnly}>WATCH ONLY · SIGNING BLOCKED</Text>
            </View>
          ))}

          <View style={styles.transportRow}>
            <View
              style={[
                styles.indicator,
                walletConnectConfigured
                  ? styles.indicatorReady
                  : styles.indicatorPending,
              ]}
            />
            <Text style={styles.transportText}>
              WalletConnect{" "}
              {walletConnectConfigured ? "configured" : "awaiting project ID"}
            </Text>
          </View>
        </View>
        <StatusBar style="light" />
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: "#12100f" },
  keyboard: { flex: 1 },
  header: {
    alignItems: "center",
    borderBottomColor: "#2a2724",
    borderBottomWidth: 1,
    flexDirection: "row",
    justifyContent: "space-between",
    paddingHorizontal: 24,
    paddingVertical: 18,
  },
  wordmark: {
    color: "#f5f0e8",
    fontSize: 20,
    fontWeight: "800",
    letterSpacing: 4,
  },
  status: {
    color: "#8c857c",
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 1.2,
  },
  content: { flex: 1, paddingHorizontal: 24, paddingTop: 52 },
  eyebrow: {
    color: "#e4a853",
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 1.8,
  },
  title: {
    color: "#f5f0e8",
    fontSize: 40,
    fontWeight: "300",
    lineHeight: 45,
    marginTop: 12,
  },
  body: {
    color: "#aaa39a",
    fontSize: 15,
    lineHeight: 23,
    marginTop: 18,
    maxWidth: 520,
  },
  card: {
    backgroundColor: "#1b1917",
    borderColor: "#34302c",
    borderRadius: 4,
    borderWidth: 1,
    marginTop: 36,
    padding: 18,
  },
  label: {
    color: "#8c857c",
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 1.4,
  },
  input: {
    borderBottomColor: "#4a443e",
    borderBottomWidth: 1,
    color: "#f5f0e8",
    fontSize: 15,
    marginTop: 12,
    paddingVertical: 12,
  },
  error: { color: "#f07d68", fontSize: 12, marginTop: 10 },
  button: {
    alignItems: "center",
    backgroundColor: "#e4a853",
    borderRadius: 3,
    marginTop: 18,
    paddingVertical: 14,
  },
  buttonPressed: { opacity: 0.76 },
  buttonText: {
    color: "#181411",
    fontSize: 11,
    fontWeight: "900",
    letterSpacing: 1.1,
  },
  accountCard: {
    borderColor: "#3a5947",
    borderRadius: 4,
    borderWidth: 1,
    marginTop: 18,
    padding: 18,
  },
  address: { color: "#d7e8dc", fontSize: 13, marginTop: 12 },
  readOnly: {
    color: "#72b18a",
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 1.1,
    marginTop: 12,
  },
  transportRow: { alignItems: "center", flexDirection: "row", marginTop: 24 },
  indicator: { borderRadius: 4, height: 8, marginRight: 10, width: 8 },
  indicatorReady: { backgroundColor: "#72b18a" },
  indicatorPending: { backgroundColor: "#e4a853" },
  transportText: { color: "#8c857c", fontSize: 12 },
});
