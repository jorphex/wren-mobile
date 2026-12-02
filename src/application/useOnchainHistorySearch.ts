import { useCallback, useRef, useState } from "react";
import { AppState } from "react-native";
import type { SQLiteDatabase } from "expo-sqlite";

import { RpcRouter } from "../adapters/rpc/router";
import {
  readOnchainHistoryPage,
  type HistorySearchMode,
} from "../adapters/rpc/onchainActivity";
import {
  onchainConfigFingerprint,
  storeOnchainHistoryPage,
} from "../adapters/sqlite/onchainActivity";
import { useWrenFocusEffect } from "../components/useWrenFocusEffect";
import type { Account } from "../domain/account";
import type { EvmChainConfig } from "../domain/chain";
import { subscribeToAccountRegistry } from "./accountRegistry";
import { subscribeToChainRegistry } from "./chainRegistry";

const activeSearches = new WeakSet<SQLiteDatabase>();

type SearchResult =
  | { readonly phase: "done" }
  | {
      readonly phase: "range";
      readonly from: number;
      readonly to: number;
      readonly contract?: string;
      readonly partial: boolean;
      readonly matches: number;
    };

export function useOnchainHistorySearch(
  database: SQLiteDatabase,
  account: Account | undefined,
  chain: EvmChainConfig | undefined,
  onStored: () => void,
  mode: HistorySearchMode = "activity",
) {
  const scope =
    account && chain?.enabled
      ? `${account.id}/${chain.id}/${onchainConfigFingerprint(chain)}`
      : undefined;
  const focused = useRef(false);
  const pending = useRef<AbortController | undefined>(undefined);
  const [filters, setFilters] = useState({ endBlock: "", contract: "" });
  const [outcome, setOutcome] = useState<{
    scope: string;
    result: SearchResult;
  }>();
  const [busy, setBusy] = useState(false);
  const [failedBefore, setFailedBefore] = useState<{
    scope: string;
    before: number | undefined;
  }>();
  const result = outcome?.scope === scope ? outcome?.result : undefined;

  const cancel = useCallback(() => {
    pending.current?.abort();
    setBusy(false);
  }, []);
  const reset = useCallback(() => {
    cancel();
    setOutcome(undefined);
    setFailedBefore(undefined);
  }, [cancel]);

  const changeFilter = (field: keyof typeof filters, value: string) => {
    setFilters((current) => ({ ...current, [field]: value }));
    reset();
  };

  useWrenFocusEffect(
    useCallback(() => {
      focused.current = true;
      const accountChanged = subscribeToAccountRegistry(reset);
      const chainChanged = subscribeToChainRegistry(reset);
      const subscription = AppState.addEventListener("change", (state) => {
        if (state !== "active") cancel();
      });
      return () => {
        focused.current = false;
        cancel();
        accountChanged();
        chainChanged();
        subscription.remove();
      };
    }, [cancel, reset]),
  );

  const search = async (before?: number, contract?: string) => {
    if (
      !scope ||
      !account ||
      !chain ||
      !focused.current ||
      AppState.currentState !== "active" ||
      pending.current ||
      activeSearches.has(database)
    )
      return;
    const controller = new AbortController();
    const rpc = new RpcRouter({
      chainId: chain.id,
      endpoints: chain.rpcEndpoints,
      activityHistoryReads: true,
    });
    pending.current = controller;
    activeSearches.add(database);
    const cancelRpc = () => rpc.cancelPending();
    controller.signal.addEventListener("abort", cancelRpc, { once: true });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, 25_000);
    setFailedBefore(undefined);
    setBusy(true);
    try {
      const page = await readOnchainHistoryPage(
        rpc,
        chain.id,
        account.address.toLowerCase(),
        before,
        controller.signal,
        mode,
        contract,
      );
      if (controller.signal.aborted) return;
      if (!page) {
        setOutcome({ scope, result: { phase: "done" } });
        return;
      }
      await storeOnchainHistoryPage(
        database,
        account,
        chain,
        page,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      setOutcome({
        scope,
        result: {
          phase: "range",
          from: page.from,
          to: page.to,
          ...(page.contract && { contract: page.contract }),
          partial: page.partial,
          matches:
            mode === "activity"
              ? page.observations.length
              : page.observations.filter((entry) =>
                  entry.approvals.some(
                    ({ token }) => !page.contract || token === page.contract,
                  ),
                ).length,
        },
      });
      onStored();
    } catch {
      if (
        focused.current &&
        AppState.currentState === "active" &&
        (timedOut || !controller.signal.aborted)
      ) {
        setFailedBefore({ scope, before });
      }
    } finally {
      clearTimeout(timer);
      controller.signal.removeEventListener("abort", cancelRpc);
      rpc.cancelPending();
      activeSearches.delete(database);
      pending.current = undefined;
      if (focused.current) setBusy(false);
    }
  };
  return {
    busy,
    result,
    search,
    reset,
    mode,
    filters,
    changeFilter,
    failure: failedBefore?.scope === scope ? failedBefore : undefined,
  };
}
