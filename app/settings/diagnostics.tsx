import Constants from "expo-constants";
import { useFocusEffect, useRouter } from "expo-router";
import { useSQLiteContext } from "expo-sqlite";
import { useCallback, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import { readChainRegistry } from "../../src/application/chainRegistry";
import { nativeVault } from "../../src/adapters/nativeVault/vault";
import { PUBLIC_DATABASE_SCHEMA_VERSION } from "../../src/adapters/sqlite/migrations";
import { WrenScreen } from "../../src/components/WrenScreen";
import { WrenStateView } from "../../src/components/WrenStateView";
import { wrenColors, wrenSpace, wrenTextStyles } from "../../src/design/wren";

interface DiagnosticsFacts {
  readonly enabledNetworks: number;
  readonly canStoreSecrets: boolean | null;
  readonly canSign: boolean | null;
}
const walletConnectConfigured = Boolean(
  process.env.EXPO_PUBLIC_WALLETCONNECT_PROJECT_ID?.trim(),
);

export default function DiagnosticsScreen() {
  const database = useSQLiteContext();
  const router = useRouter();
  const [facts, setFacts] = useState<DiagnosticsFacts>();
  const [error, setError] = useState(false);
  const generation = useRef(0);
  const load = useCallback(async () => {
    const current = ++generation.current;
    try {
      const [registry, vaultStatus] = await Promise.all([
        readChainRegistry(database),
        nativeVault.getStatus().catch(() => null),
      ]);
      if (current !== generation.current) return;
      setFacts({
        enabledNetworks: registry.chains.filter((chain) => chain.enabled)
          .length,
        canStoreSecrets: vaultStatus?.canStoreSecrets ?? null,
        canSign: vaultStatus?.canSign ?? null,
      });
      setError(false);
    } catch {
      if (current === generation.current) setError(true);
    }
  }, [database]);
  useFocusEffect(
    useCallback(() => {
      void load();
      return () => {
        generation.current += 1;
      };
    }, [load]),
  );
  return (
    <WrenScreen
      backLabel="Settings"
      onBack={() =>
        router.canGoBack() ? router.back() : router.replace("/settings")
      }
      subtitle="View-only local facts."
      title="Diagnostics"
    >
      {!facts && !error ? (
        <WrenStateView
          kind="loading"
          message="Reading local configuration."
          title="Loading diagnostics…"
        />
      ) : error ? (
        <WrenStateView
          actionLabel="Try again"
          kind="error"
          message="Diagnostics could not be read."
          onAction={() => void load()}
          title="Diagnostics unavailable"
        />
      ) : facts ? (
        <View style={styles.facts}>
          <Fact
            label="App version"
            value={Constants.expoConfig?.version ?? "Unavailable"}
          />
          <Fact
            label="Database schema"
            value={`v${PUBLIC_DATABASE_SCHEMA_VERSION}`}
          />
          <Fact
            label="Secret storage"
            value={capabilityValue(facts.canStoreSecrets)}
          />
          <Fact label="Native signing" value={capabilityValue(facts.canSign)} />
          <Fact
            label="WalletConnect configured"
            value={walletConnectConfigured ? "Yes" : "No"}
          />
          <Fact
            label="Enabled networks"
            value={String(facts.enabledNetworks)}
          />
        </View>
      ) : null}
    </WrenScreen>
  );
}
function capabilityValue(value: boolean | null): string {
  if (value === null) return "Unavailable";
  return value ? "Available" : "Disabled in this build";
}
function Fact({ label, value }: Readonly<{ label: string; value: string }>) {
  return (
    <View style={styles.fact}>
      <Text style={styles.label}>{label}</Text>
      <Text style={styles.value}>{value}</Text>
    </View>
  );
}
const styles = StyleSheet.create({
  facts: { borderTopColor: wrenColors.borderSubtle, borderTopWidth: 1 },
  fact: {
    borderBottomColor: wrenColors.borderSubtle,
    borderBottomWidth: 1,
    gap: wrenSpace[1],
    paddingVertical: wrenSpace[3],
  },
  label: { ...wrenTextStyles.small, color: wrenColors.textMuted },
  value: { ...wrenTextStyles.body, color: wrenColors.textPrimary },
});
