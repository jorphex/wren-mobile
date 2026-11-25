import { useRouter } from "expo-router";
import { useCallback, useState } from "react";

import { usePublicDatabase } from "../../src/components/PublicDatabaseProvider";
import {
  listManagedVaultAccountSnapshots,
  type ManagedVaultAccountSnapshot,
} from "../../src/adapters/sqlite/secretAccounts";
import { WrenIcon } from "../../src/components/WrenIcon";
import { WrenListSection } from "../../src/components/WrenLedger";
import { WrenListRow } from "../../src/components/WrenListRow";
import { WrenScreen } from "../../src/components/WrenScreen";
import { WrenStateView } from "../../src/components/WrenStateView";
import { useSingleNavigation } from "../../src/components/useSingleNavigation";
import { useWrenFocusEffect } from "../../src/components/useWrenFocusEffect";
import { compactAddress } from "../../src/design/addressPresentation";

export default function VaultsScreen() {
  const database = usePublicDatabase();
  const router = useRouter();
  const navigateOnce = useSingleNavigation();
  const [vaults, setVaults] =
    useState<readonly ManagedVaultAccountSnapshot[]>();
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);

  useWrenFocusEffect(
    useCallback(() => {
      // Retry recreates this focus scope without clearing the current list.
      void revision;
      let active = true;
      setFailed(false);
      void listManagedVaultAccountSnapshots(database).then(
        (snapshots) => {
          if (active) setVaults(snapshots);
        },
        () => {
          if (active) setFailed(true);
        },
      );
      return () => {
        active = false;
      };
    }, [database, revision]),
  );

  return (
    <WrenScreen
      backLabel="Control"
      onBack={() =>
        router.canGoBack() ? router.back() : router.replace("/control")
      }
      title="Vaults"
    >
      {failed ? (
        <WrenStateView
          actionLabel="Try again"
          kind="error"
          message="Saved vaults could not be read."
          onAction={() => setRevision((current) => current + 1)}
          title="Vaults unavailable"
        />
      ) : vaults === undefined ? (
        <WrenStateView
          kind="loading"
          message="Reading saved vaults."
          title="Loading vaults…"
        />
      ) : vaults.length === 0 ? (
        <WrenStateView
          actionLabel="Add account"
          kind="empty"
          message="Watch-only accounts have no signing vault."
          onAction={() => void navigateOnce("/accounts/add")}
          title="No vaults on this device"
        />
      ) : (
        <WrenListSection title="On this device">
          {vaults.map(({ vault, accounts }) => (
            <WrenListRow
              key={vault.vaultId}
              leading={<WrenIcon name="key" size={18} />}
              onPress={() => void navigateOnce(`/vaults/${vault.vaultId}`)}
              subtitle={
                vault.deletionRequestedAt !== null
                  ? "Deletion needs finishing"
                  : accounts[0]
                    ? compactAddress(accounts[0].address)
                    : "No derived accounts"
              }
              title={vault.type === "seed" ? "Recovery phrase" : "Private key"}
            />
          ))}
        </WrenListSection>
      )}
    </WrenScreen>
  );
}
