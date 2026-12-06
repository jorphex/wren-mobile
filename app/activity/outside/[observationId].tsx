import { useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useState } from "react";
import { AppState, Linking } from "react-native";

import {
  onchainConfigFingerprint,
  readOnchainObservation,
  type StoredOnchainObservation,
} from "../../../src/adapters/sqlite/onchainActivity";
import { activityExplorerTransactionUrl } from "../../../src/application/activityDetailConvenience";
import { useAccountRegistry } from "../../../src/application/useAccountRegistry";
import { useChainRegistry } from "../../../src/application/useChainRegistry";
import { useBalancePrivacyPresentation } from "../../../src/components/assets/useBalancePrivacyPresentation";
import { usePublicDatabase } from "../../../src/components/PublicDatabaseProvider";
import { useWrenFocusEffect } from "../../../src/components/useWrenFocusEffect";
import { WrenButton } from "../../../src/components/WrenButton";
import {
  WrenFactRow,
  WrenLedgerSection,
} from "../../../src/components/WrenLedger";
import { WrenScreen } from "../../../src/components/WrenScreen";
import { WrenStateView } from "../../../src/components/WrenStateView";
import { networkPresentationName } from "../../../src/design/networkPresentation";
import { formatBaseUnits } from "../../../src/domain/balance";

const NO_SCOPES = Object.freeze([]);
const REFERENCE = /^(eip155:[1-9][0-9]*)-(0x[0-9a-f]{64})$/u;

export default function OutsideActivityRoute() {
  const router = useRouter();
  const database = usePublicDatabase();
  const { observationId } = useLocalSearchParams<{
    observationId?: string | string[];
  }>();
  const reference =
    typeof observationId === "string" ? REFERENCE.exec(observationId) : null;
  const chainId = reference?.[1];
  const hash = reference?.[2];
  const accounts = useAccountRegistry(database);
  const chains = useChainRegistry(database);
  const accountId = accounts.snapshot?.selected?.id;
  const chain = chains.snapshot?.chains.find(
    (entry) => entry.id === chainId && entry.enabled,
  );
  const privacy = useBalancePrivacyPresentation(database, NO_SCOPES);
  const scope =
    accountId && chain && hash
      ? `${accountId}/${chain.id}/${onchainConfigFingerprint(chain)}/${hash}`
      : undefined;
  const [loaded, setLoaded] = useState<{
    scope: string;
    observation: StoredOnchainObservation;
  }>();
  const detail = loaded?.scope === scope ? loaded?.observation : undefined;
  const [loading, setLoading] = useState(false);
  const [failure, setFailure] = useState(false);

  useWrenFocusEffect(
    useCallback(() => {
      let generation = 0;
      const refresh = async () => {
        const current = ++generation;
        setLoaded(undefined);
        setFailure(false);
        if (
          !scope ||
          !accountId ||
          !chain ||
          !hash ||
          AppState.currentState !== "active"
        ) {
          setLoading(false);
          return;
        }
        setLoading(true);
        try {
          const observation = await readOnchainObservation(
            database,
            accountId,
            chain,
            hash,
          );
          if (
            observation &&
            generation === current &&
            AppState.currentState === "active"
          )
            setLoaded({ scope, observation });
        } catch {
          if (generation === current) setFailure(true);
        } finally {
          if (generation === current) setLoading(false);
        }
      };
      const subscription = AppState.addEventListener(
        "change",
        () => void refresh(),
      );
      void refresh();
      return () => {
        generation += 1;
        setLoaded(undefined);
        subscription.remove();
      };
    }, [database, accountId, chain, hash, scope]),
  );

  const explorerUrl =
    detail &&
    chain &&
    activityExplorerTransactionUrl(
      chain.explorer ?? null,
      detail.transactionHash,
    );
  return (
    <WrenScreen
      title={detail?.action ?? "Transaction details"}
      {...(detail && chain
        ? {
            subtitle: `Outside Wren · ${networkPresentationName(chain.id, chain.name)}`,
          }
        : {})}
      onBack={() =>
        router.canGoBack() ? router.back() : router.replace("/activity")
      }
    >
      {detail && chain ? (
        <>
          <WrenLedgerSection title="Onchain observation">
            <WrenFactRow
              label="Receipt"
              value={detail.success ? "Confirmed" : "Failed"}
            />
            <WrenFactRow
              label="Date"
              value={new Date(detail.timestampMs).toLocaleString()}
            />
            <WrenFactRow
              label="Block"
              value={detail.blockNumber.toLocaleString()}
            />
            <WrenFactRow
              label="From"
              value={detail.from}
              valueRole="technical"
            />
            <WrenFactRow
              label="To"
              value={detail.to ?? "Contract deployment"}
              valueRole="technical"
            />
            {detail.value !== "0x0" ? (
              <WrenFactRow
                label="Native value"
                value={
                  privacy.accountValuesHidden
                    ? "••••"
                    : `${formatBaseUnits(BigInt(detail.value), chain.nativeCurrency.decimals)} ${chain.nativeCurrency.symbol}`
                }
              />
            ) : null}
            <WrenFactRow
              label="Transaction hash"
              value={detail.transactionHash}
              valueRole="technical"
            />
          </WrenLedgerSection>
          {explorerUrl ? (
            <WrenButton
              label="Open in network explorer"
              variant="secondary"
              onPress={() => {
                if (AppState.currentState === "active")
                  void Linking.openURL(explorerUrl).catch(() =>
                    setFailure(true),
                  );
              }}
            />
          ) : null}
          {failure ? (
            <WrenStateView
              kind="error"
              title="Explorer unavailable"
              message="Try opening it again."
            />
          ) : null}
        </>
      ) : (
        <WrenStateView
          kind={loading ? "loading" : failure ? "error" : "empty"}
          title={loading ? "Loading transaction…" : "Transaction unavailable"}
          message={
            loading
              ? "Loading transaction details…"
              : failure
                ? "Couldn’t load this transaction. Search Activity to find it again."
                : "Search Activity on this network to find the transaction again."
          }
        />
      )}
    </WrenScreen>
  );
}
