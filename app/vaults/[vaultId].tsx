import {
  useFocusEffect,
  useLocalSearchParams,
  useNavigation,
  useRouter,
} from "expo-router";
import { useSQLiteContext } from "expo-sqlite";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import {
  deleteManagedVault,
  type AccountRemovalDependencies,
} from "../../src/application/accountRemoval";
import { createProductionAccountRemovalDependencies } from "../../src/application/accountRemovalRuntime.native";
import { createDeferredAccountRegistryNotification } from "../../src/application/accountRegistryEvents";
import { useVaultLifecycle } from "../../src/application/useVaultLifecycle";
import { canDeriveSeedAccounts } from "../../src/application/nativeSeedAccountDerivation";
import {
  nativeAuthorityCoordinator,
  revealPrivateKey,
  revealRecoveryPhrase,
} from "../../src/application/nativeSecretAccounts";
import {
  readManagedVaultAccountSnapshot,
  type ManagedVaultAccountSnapshot,
} from "../../src/adapters/sqlite/secretAccounts";
import { WrenButton } from "../../src/components/WrenButton";
import {
  WrenFactRow,
  WrenFormSection,
  WrenLedgerSection,
  WrenListSection,
} from "../../src/components/WrenLedger";
import { WrenListRow } from "../../src/components/WrenListRow";
import { WrenNotice } from "../../src/components/WrenNotice";
import { WrenScreen } from "../../src/components/WrenScreen";
import { WrenStateView } from "../../src/components/WrenStateView";
import { useSingleNavigation } from "../../src/components/useSingleNavigation";
import {
  wrenColors,
  wrenMotion,
  wrenSpace,
  wrenTextStyles,
} from "../../src/design/wren";
import { compactAddress } from "../../src/design/addressPresentation";

const VAULT_ID = /^[0-9a-f]{32}$/;
const PROTECTED_ACTION_SETTLEMENT_MILLIS = wrenMotion.page + wrenMotion.fast;

async function settleProtectedPresenter(): Promise<void> {
  await new Promise<void>((resolve) => {
    setTimeout(() => {
      requestIdleCallback(() => resolve(), { timeout: wrenMotion.slow });
    }, PROTECTED_ACTION_SETTLEMENT_MILLIS);
  });
}

export default function VaultSettingsScreen() {
  const params = useLocalSearchParams<{
    vaultId?: string | string[];
  }>();
  const vaultId = useMemo(
    () =>
      typeof params.vaultId === "string" && VAULT_ID.test(params.vaultId)
        ? params.vaultId
        : undefined,
    [params.vaultId],
  );
  const database = useSQLiteContext();
  const navigation = useNavigation();
  const router = useRouter();
  const navigateOnce = useSingleNavigation();
  const vaultLifecycle = useVaultLifecycle(database);
  const registryNotification = useMemo(
    () => createDeferredAccountRegistryNotification(),
    [],
  );
  const dependencies = useMemo<AccountRemovalDependencies>(() => {
    const production = createProductionAccountRemovalDependencies(database, {
      // Android credential and secure-dialog windows must be fully gone before
      // their resulting React state can update under Fabric.
      deferNativeStatusPublication: true,
    });
    return Object.freeze({
      ...production,
      notifyCommitted: registryNotification.defer,
    });
  }, [database, registryNotification]);
  const [snapshot, setSnapshot] = useState<ManagedVaultAccountSnapshot>();
  const [resolved, setResolved] = useState(false);
  const [message, setMessage] = useState<string>();
  const mounted = useRef(false);
  const generation = useRef(0);
  const loadedVaultId = useRef<string | undefined>(undefined);
  const allowNavigation = useRef(false);
  const protectedAction = useRef<"reveal" | "deletion" | undefined>(undefined);

  const publishStateAfterInteractions = useCallback(() => {
    requestIdleCallback(
      () => {
        registryNotification.flush();
        nativeAuthorityCoordinator.publishStatusChanged();
      },
      { timeout: wrenMotion.slow },
    );
  }, [registryNotification]);
  const publishStateAfterNavigation = useCallback(() => {
    setTimeout(() => {
      requestIdleCallback(
        () => {
          registryNotification.flush();
          nativeAuthorityCoordinator.publishStatusChanged();
        },
        { timeout: wrenMotion.slow },
      );
    }, wrenMotion.page);
  }, [registryNotification]);

  const load = useCallback(async () => {
    const requestGeneration = ++generation.current;
    const identityChanged = loadedVaultId.current !== vaultId;
    if (identityChanged) {
      setSnapshot(undefined);
      setResolved(false);
    }
    setMessage(undefined);
    try {
      const next = vaultId
        ? await readManagedVaultAccountSnapshot(database, vaultId)
        : undefined;
      if (mounted.current && requestGeneration === generation.current) {
        loadedVaultId.current = vaultId;
        setSnapshot(next);
        setResolved(true);
      }
    } catch {
      if (mounted.current && requestGeneration === generation.current) {
        if (identityChanged) setSnapshot(undefined);
        setResolved(true);
        setMessage("Vault details could not be loaded.");
      }
    }
  }, [database, vaultId]);

  useFocusEffect(
    useCallback(() => {
      mounted.current = true;
      void load();
      return () => {
        mounted.current = false;
        generation.current += 1;
      };
    }, [load]),
  );

  useEffect(
    () =>
      navigation.addListener("beforeRemove", (event) => {
        if (protectedAction.current && !allowNavigation.current) {
          event.preventDefault();
        }
      }),
    [navigation],
  );

  const leave = () => {
    if (protectedAction.current) return;
    if (router.canGoBack()) router.back();
    else router.replace("/accounts");
  };

  const runDeletion = async () => {
    if (!vaultId || protectedAction.current) return;
    // Do not change the React tree while Android attaches the native secure
    // presenter. Rapid busy/disabled mutations can be merged with that native
    // fragment transaction by Fabric and leave its host tree inconsistent.
    protectedAction.current = "deletion";
    try {
      const result = await deleteManagedVault(dependencies, vaultId);
      await settleProtectedPresenter();
      if (!mounted.current) {
        publishStateAfterInteractions();
        return;
      }
      if (result.outcome === "deleted") {
        allowNavigation.current = true;
        publishStateAfterNavigation();
        // A vault lives in a different nested stack from its account detail.
        // Settle at the stable management parent so no deleted account or vault
        // route can remain beneath a replacement Accounts screen.
        router.dismissTo("/control");
        return;
      }
      if (result.deletionPending) {
        setMessage(undefined);
      }
      publishStateAfterInteractions();
      await load();
    } catch {
      await settleProtectedPresenter();
      if (!mounted.current) {
        publishStateAfterInteractions();
        return;
      }
      await load();
      if (!mounted.current) {
        publishStateAfterInteractions();
        return;
      }
      publishStateAfterInteractions();
      setMessage("Could not finish vault deletion. Retry to continue.");
    } finally {
      protectedAction.current = undefined;
    }
  };

  const reveal = async () => {
    if (!snapshot || !nativeAvailable || pending || protectedAction.current) {
      return;
    }
    protectedAction.current = "reveal";
    try {
      if (snapshot.vault.type === "seed") {
        await revealRecoveryPhrase(database, snapshot.vault.vaultId);
      } else {
        await revealPrivateKey(database, snapshot.vault.vaultId);
      }
    } catch {
      if (mounted.current) {
        setMessage("The protected secret view could not be opened. Try again.");
      }
    } finally {
      protectedAction.current = undefined;
    }
  };

  const pending = snapshot?.vault.deletionRequestedAt !== null;
  const nativeAvailable =
    vaultLifecycle.phase === "ready"
      ? vaultLifecycle.status.canStoreSecrets
      : false;

  return (
    <WrenScreen backLabel="Account" onBack={leave} title="Vault settings">
      {!resolved ? (
        <WrenStateView
          kind="loading"
          message="Reading public vault details."
          title="Loading vault…"
        />
      ) : !snapshot ? (
        <WrenStateView
          actionLabel="Back to accounts"
          kind="error"
          message={message ?? "This vault is not available."}
          onAction={() => router.replace("/accounts")}
          title="Vault unavailable"
        />
      ) : (
        <View style={styles.content}>
          {pending ? (
            <WrenNotice
              message="Accounts in this vault are disabled. Retry to finish removing it."
              tone="warning"
              title="Vault deletion was interrupted"
            />
          ) : null}
          {message ? (
            <WrenNotice
              message={message}
              tone="danger"
              title="Vault action stopped"
            />
          ) : null}
          <WrenLedgerSection title="Vault details">
            <WrenFactRow
              label="Type"
              value={
                snapshot.vault.type === "seed"
                  ? "Recovery phrase"
                  : "Private key"
              }
            />
            {snapshot.accounts.map((account, index) => (
              <WrenFactRow
                key={account.id}
                label={
                  snapshot.accounts.length === 1
                    ? "Account"
                    : `Account ${index + 1}`
                }
                value={
                  <Text
                    accessibilityLabel={`Account address ${account.address}`}
                    numberOfLines={1}
                    style={styles.addressValue}
                  >
                    {compactAddress(account.address)}
                  </Text>
                }
              />
            ))}
          </WrenLedgerSection>
          {!pending ? (
            <>
              <WrenListSection title="Backup and recovery">
                <WrenListRow
                  accessibilityHint="Opens a protected, timed secret view after device authentication"
                  disabled={!nativeAvailable}
                  onPress={() => void reveal()}
                  title={
                    snapshot.vault.type === "seed"
                      ? "View recovery phrase"
                      : "View private key"
                  }
                />
              </WrenListSection>
              {!nativeAvailable ? (
                <WrenNotice
                  message="Protected secret viewing is unavailable on this device."
                  title="Cannot open secret"
                  tone="warning"
                />
              ) : null}
            </>
          ) : null}
          {snapshot.vault.type === "seed" &&
          !pending &&
          nativeAvailable &&
          canDeriveSeedAccounts(vaultLifecycle.status) ? (
            <WrenListSection title="Accounts">
              <WrenListRow
                accessibilityHint="Choose another account number from this recovery phrase"
                onPress={() =>
                  protectedAction.current
                    ? undefined
                    : navigateOnce({
                        pathname: "/accounts/derive",
                        params: { vaultId: snapshot.vault.vaultId },
                      })
                }
                subtitle="Add another address from this recovery phrase."
                title="Add another account"
              />
            </WrenListSection>
          ) : null}
          <WrenFormSection title="Delete vault">
            {vaultLifecycle.phase === "starting" ? (
              <WrenNotice
                message="Deletion stays disabled until this check finishes."
                tone="pending"
                title="Checking secure storage"
              />
            ) : vaultLifecycle.phase === "error" ? (
              <View style={styles.retry}>
                <WrenNotice
                  message="Deletion remains disabled."
                  tone="warning"
                  title="Could not check secure storage"
                />
                <WrenButton
                  label="Try again"
                  onPress={vaultLifecycle.refresh}
                  variant="secondary"
                />
              </View>
            ) : !nativeAvailable ? (
              <WrenNotice
                message="This build or device has not passed the required checks."
                tone="warning"
                title="Vault deletion is not available right now"
              />
            ) : null}
            <WrenButton
              accessibilityHint={
                pending
                  ? "Opens the protected deletion review again"
                  : "Opens a protected irreversible deletion review"
              }
              disabled={!nativeAvailable}
              label={pending ? "Retry deletion" : "Review deletion"}
              onPress={() => void runDeletion()}
              variant="danger"
            />
          </WrenFormSection>
        </View>
      )}
    </WrenScreen>
  );
}

const styles = StyleSheet.create({
  content: { gap: wrenSpace[4] },
  addressValue: {
    ...wrenTextStyles.mono,
    color: wrenColors.textPrimary,
  },
  retry: { gap: wrenSpace[2] },
});
