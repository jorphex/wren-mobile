import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useRef, useState } from "react";

import { nativeVault } from "../../src/adapters/nativeVault/vault";
import { readAccountRegistryInTransaction } from "../../src/adapters/sqlite/accountRegistry";
import { readEvmChainRegistryInTransaction } from "../../src/adapters/sqlite/chains";
import { subscribeToAccountRegistry } from "../../src/application/accountRegistry";
import { subscribeToChainRegistry } from "../../src/application/chainRegistry";
import { usePublicDatabase } from "../../src/components/PublicDatabaseProvider";
import { SweepFlow } from "../../src/components/send/SweepFlow";
import { WrenScreen } from "../../src/components/WrenScreen";
import { WrenStateView } from "../../src/components/WrenStateView";
import type { SecretAccount } from "../../src/domain/account";
import type { EvmChainConfig } from "../../src/domain/chain";
import { isSweepSupportedChain } from "../../src/domain/sweep";

type Scope = Readonly<{ account: SecretAccount; chain: EvmChainConfig }>;
type SweepEntry = Scope | "unavailable" | "network" | "error";

export default function SweepScreen() {
  const database = usePublicDatabase();
  const router = useRouter();
  const [entry, setEntry] = useState<SweepEntry>();
  const retry = useRef<() => void>(undefined);
  const back = () => {
    if (router.canGoBack()) router.back();
    else router.replace("/send");
  };

  useFocusEffect(
    useCallback(() => {
      let generation = 0;
      const load = () => {
        const current = ++generation;
        setEntry(undefined);
        void (async () => {
          const status = await nativeVault.getStatus();
          if (current !== generation) return;
          if (!status.qualificationBuild || !status.canSignSweepCall) {
            setEntry("unavailable");
            return;
          }
          let scope: SweepEntry = "unavailable";
          await database.withExclusiveTransactionAsync(async (transaction) => {
            const { selected: account } =
              await readAccountRegistryInTransaction(transaction);
            const { selected: chain } =
              await readEvmChainRegistryInTransaction(transaction);
            if (!account || account.type === "watch") return;
            scope =
              chain.enabled && isSweepSupportedChain(chain.id)
                ? { account, chain }
                : "network";
          });
          if (current === generation) setEntry(scope);
        })().catch(() => {
          if (current === generation) setEntry("error");
        });
      };
      retry.current = load;
      const unsubscribeAccount = subscribeToAccountRegistry(load);
      const unsubscribeChain = subscribeToChainRegistry(load);
      load();
      return () => {
        generation += 1;
        retry.current = undefined;
        unsubscribeAccount();
        unsubscribeChain();
      };
    }, [database]),
  );

  if (entry && typeof entry === "object") {
    return (
      <SweepFlow
        account={entry.account}
        chain={entry.chain}
        database={database}
        onBack={back}
      />
    );
  }

  return (
    <WrenScreen onBack={back} title="Sweep assets">
      {entry === undefined ? (
        <WrenStateView
          kind="loading"
          message="Checking wallet and network details."
          title="Opening Sweep…"
        />
      ) : entry === "network" ? (
        <WrenStateView
          kind="empty"
          message="Select Ethereum or Sepolia in Networks to use Sweep."
          title="Sweep unavailable on this network"
        />
      ) : entry === "error" ? (
        <WrenStateView
          actionLabel="Try again"
          kind="error"
          message="Wallet and network details could not be checked."
          onAction={() => retry.current?.()}
          title="Sweep unavailable"
        />
      ) : (
        <WrenStateView
          kind="empty"
          message="Sweep requires a signing account on this device and isn’t enabled in this version of Wren."
          title="Sweep unavailable"
        />
      )}
    </WrenScreen>
  );
}
