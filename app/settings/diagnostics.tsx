import * as Clipboard from "expo-clipboard";
import Constants from "expo-constants";
import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useRef, useState } from "react";
import {
  AccessibilityInfo,
  Platform,
  StyleSheet,
  Text,
  View,
} from "react-native";

import { usePublicDatabase } from "../../src/components/PublicDatabaseProvider";
import { nativeVault } from "../../src/adapters/nativeVault/vault";
import { readTransactionNotificationPreference } from "../../src/adapters/sqlite/transactionNotificationPreference";
import { readChainRegistry } from "../../src/application/chainRegistry";
import { buildSanitizedDiagnosticsBundle } from "../../src/application/diagnosticsBundle";
import { PUBLIC_DATABASE_SCHEMA_VERSION } from "../../src/adapters/sqlite/migrations";
import { WrenButton } from "../../src/components/WrenButton";
import { WrenActionShelf } from "../../src/components/WrenActionShelf";
import { wrenCopyFeedback } from "../../src/components/WrenHaptics";
import { WrenIcon } from "../../src/components/WrenIcon";
import { WrenNotice } from "../../src/components/WrenNotice";
import { WrenScreen } from "../../src/components/WrenScreen";
import { WrenStateView } from "../../src/components/WrenStateView";
import {
  WrenFilmFrame,
  WrenSunkenWell,
} from "../../src/components/WrenSurface";
import { wrenColors, wrenSpace, wrenTextStyles } from "../../src/design/wren";

interface DiagnosticsFacts {
  readonly bundle: string;
}

const walletConnectConfigured = /^[0-9a-f]{32}$/i.test(
  process.env.EXPO_PUBLIC_WALLETCONNECT_PROJECT_ID?.trim() ?? "",
);

export default function DiagnosticsScreen() {
  const database = usePublicDatabase();
  const router = useRouter();
  const [facts, setFacts] = useState<DiagnosticsFacts>();
  const [error, setError] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const [copied, setCopied] = useState(false);
  const generation = useRef(0);
  const load = useCallback(async () => {
    const current = ++generation.current;
    setCopied(false);
    try {
      const [registry, notification, vaultStatus] = await Promise.all([
        readChainRegistry(database),
        readTransactionNotificationPreference(database),
        nativeVault.getStatus().catch(() => null),
      ]);
      if (current !== generation.current) return;
      setFacts({
        bundle: buildSanitizedDiagnosticsBundle({
          appVersion: Constants.expoConfig?.version ?? "unavailable",
          capabilities: {
            canExecuteWalletCalls: vaultStatus?.canExecuteWalletCalls ?? null,
            canExecuteEarnWorkflow: vaultStatus?.canExecuteEarnWorkflow ?? null,
            canRevokeEip7702: vaultStatus?.canRevokeEip7702 ?? null,
            canDeriveSeedAccounts: vaultStatus?.canDeriveSeedAccounts ?? null,
            canSignEip712V4: vaultStatus?.canSignEip712V4 ?? null,
            canSignNativeTransfer: vaultStatus?.canSignNativeTransfer ?? null,
            canEditEip1559Fees: vaultStatus?.canEditEip1559Fees ?? null,
            canSignContractCall: vaultStatus?.canSignContractCall ?? null,
            canSignPersonalMessage: vaultStatus?.canSignPersonalMessage ?? null,
            canStoreSecrets: vaultStatus?.canStoreSecrets ?? null,
            canTransferErc20: vaultStatus?.canTransferErc20 ?? null,
            nativeCoreSelfTestPassed: vaultStatus?.coreSelfTestPassed ?? null,
            walletConnectConfigured,
          },
          chains: registry.chains,
          databaseHealth: "available",
          databaseSchemaVersion: PUBLIC_DATABASE_SCHEMA_VERSION,
          notificationPreference: notification.preference,
          runtime: `${Platform.OS} ${Constants.systemVersion ?? "unavailable"}`,
        }),
      });
      setError(false);
      setCopyFailed(false);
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
  const copy = useCallback(async () => {
    if (!facts) return;
    const current = generation.current;
    try {
      if (!(await Clipboard.setStringAsync(facts.bundle)))
        throw new Error("clipboard-write-failed");
      if (current !== generation.current) return;
      wrenCopyFeedback();
      setCopied(true);
      setCopyFailed(false);
      AccessibilityInfo.announceForAccessibility("Diagnostics copied");
    } catch {
      if (current === generation.current) {
        setCopied(false);
        setCopyFailed(true);
      }
    }
  }, [facts]);
  return (
    <WrenScreen
      actionShelf={
        facts && !error ? (
          <WrenActionShelf>
            <WrenButton
              icon={
                <WrenIcon
                  name={copied ? "check" : "copy"}
                  color={copied ? wrenColors.success : wrenColors.textInverse}
                  size={18}
                />
              }
              label={copied ? "Copied" : "Copy diagnostics"}
              onPress={() => void copy()}
              variant={copied ? "success" : "primary"}
            />
          </WrenActionShelf>
        ) : undefined
      }
      backLabel="Settings"
      onBack={() =>
        router.canGoBack() ? router.back() : router.replace("/settings")
      }
      subtitle="A local support bundle with private data excluded."
      title="Diagnostics"
    >
      {!facts && !error ? (
        <WrenStateView
          kind="loading"
          message="Reading local configuration…"
          title="Loading diagnostics…"
        />
      ) : error ? (
        <WrenStateView
          actionLabel="Try again"
          kind="error"
          message="Couldn’t read diagnostics."
          onAction={() => void load()}
          title="Diagnostics unavailable"
        />
      ) : facts ? (
        <View style={styles.content}>
          {copyFailed ? (
            <WrenNotice
              message="Couldn’t copy diagnostics."
              title="Could not copy"
              tone="danger"
            />
          ) : null}
          <WrenFilmFrame>
            <WrenSunkenWell>
              <Text accessibilityRole="header" style={styles.label}>
                Preview
              </Text>
              <Text selectable style={styles.bundle}>
                {facts.bundle}
              </Text>
            </WrenSunkenWell>
          </WrenFilmFrame>
        </View>
      ) : null}
    </WrenScreen>
  );
}

const styles = StyleSheet.create({
  content: { gap: wrenSpace[3] },
  label: {
    ...wrenTextStyles.heading,
    fontSize: 14,
    lineHeight: 20,
    color: wrenColors.textSecondary,
    paddingHorizontal: wrenSpace[3],
    paddingTop: wrenSpace[3],
  },
  bundle: {
    ...wrenTextStyles.mono,
    color: wrenColors.textTertiary,
    padding: wrenSpace[3],
  },
});
