import { useCallback, useMemo, useRef, useState } from "react";
import { AppState } from "react-native";

import { usePublicDatabase } from "../PublicDatabaseProvider";
import { createKongEarnCatalogMetadataAdapter } from "../../adapters/yearn/kongCatalog";
import {
  createEarnReadOnlyCatalogView,
  freshEarnCatalogMetadata,
} from "../../application/earnReadOnlyCatalog";
import { subscribeToChainRegistry } from "../../application/chainRegistry";
import { subscribeToAccountRegistry } from "../../application/accountRegistry";
import { readEarnReadAuthoritySnapshot } from "../../application/earnReadAuthority";
import { startEarnReadLifecycle } from "../../application/earnReadLifecycle";
import type { Account } from "../../domain/account";
import type { EvmChainConfig } from "../../domain/chain";
import type {
  EarnCatalogMetadataEvidence,
  EarnCatalogMetadataPort,
} from "../../ports/earnCatalogMetadata";
import { useWrenFocusEffect } from "../useWrenFocusEffect";
import { useExternalServices } from "../useExternalServices";

export type EarnCatalogLoadPhase = "loading" | "ready" | "error";
export type EarnMetadataLoadPhase =
  "loading" | "ready" | "unavailable" | "suspended";

interface EarnCatalogState {
  readonly phase: EarnCatalogLoadPhase;
  readonly chains: readonly EvmChainConfig[] | undefined;
  readonly accounts: readonly Account[];
  readonly selectedAccount: Account | undefined;
  readonly metadataPhase: EarnMetadataLoadPhase;
  readonly metadata: EarnCatalogMetadataEvidence | undefined;
  readonly message: string | undefined;
}

const INITIAL_STATE: EarnCatalogState = Object.freeze({
  phase: "loading",
  chains: undefined,
  accounts: Object.freeze([]),
  selectedAccount: undefined,
  metadataPhase: "loading",
  metadata: undefined,
  message: undefined,
});

function safeCancelMetadata(port: EarnCatalogMetadataPort | undefined): void {
  try {
    port?.cancelPending();
  } catch {
    // Cleanup cannot turn optional third-party evidence into an app failure.
  }
}

/**
 * Focus-scoped read-only Earn context. Kong receives no account. Account
 * addresses leave the app only through the separate per-vault position hook.
 */
export function useEarnCatalog() {
  const database = usePublicDatabase();
  const { earn: permission, preferences } = useExternalServices();
  const [state, setState] = useState<EarnCatalogState>(INITIAL_STATE);
  const [revision, setRevision] = useState(0);
  const generation = useRef(0);
  const cachedMetadata = useRef<EarnCatalogMetadataEvidence | undefined>(
    undefined,
  );
  const metadataPort = useRef<EarnCatalogMetadataPort | undefined>(undefined);

  const stopWork = useCallback(() => {
    generation.current += 1;
    safeCancelMetadata(metadataPort.current);
    metadataPort.current = undefined;
  }, []);

  const load = useCallback(async () => {
    if (AppState.currentState !== "active") {
      stopWork();
      setState({
        ...INITIAL_STATE,
        metadataPhase: "suspended",
      });
      return;
    }
    stopWork();
    const requestGeneration = generation.current;
    const allowed = permission !== undefined && !permission.aborted;
    const retainedMetadata = allowed
      ? freshEarnCatalogMetadata(cachedMetadata.current, Date.now())
      : undefined;
    const kong =
      allowed && !retainedMetadata
        ? createKongEarnCatalogMetadataAdapter()
        : undefined;
    const cancelMetadata = () => safeCancelMetadata(kong);
    if (kong)
      permission?.addEventListener("abort", cancelMetadata, { once: true });
    metadataPort.current = kong;
    setState((current) =>
      current.phase === "ready"
        ? {
            ...current,
            metadataPhase: retainedMetadata
              ? "ready"
              : allowed
                ? current.metadataPhase
                : "unavailable",
          }
        : {
            ...INITIAL_STATE,
            metadataPhase: allowed ? "loading" : "unavailable",
          },
    );

    const localPromise = readEarnReadAuthoritySnapshot(database).then(
      (authority) => {
        if (
          requestGeneration !== generation.current ||
          AppState.currentState !== "active"
        ) {
          return;
        }
        const accounts = authority.accounts;
        setState({
          phase: "ready",
          chains: authority.chains,
          accounts,
          selectedAccount: authority.selectedAccount ?? undefined,
          metadataPhase: retainedMetadata
            ? "ready"
            : allowed
              ? "loading"
              : "unavailable",
          metadata: retainedMetadata,
          message: undefined,
        });
      },
    );

    const metadataPromise = kong?.fetch().catch(() => undefined);
    try {
      const [, metadata] = await Promise.all([localPromise, metadataPromise]);
      if (
        requestGeneration !== generation.current ||
        AppState.currentState !== "active" ||
        !kong ||
        permission?.aborted
      ) {
        return;
      }
      cachedMetadata.current = metadata;
      setState((current) => ({
        ...current,
        metadataPhase: metadata ? "ready" : "unavailable",
        metadata,
      }));
    } catch {
      cancelMetadata();
      if (
        requestGeneration === generation.current &&
        AppState.currentState === "active"
      ) {
        setState({
          ...INITIAL_STATE,
          phase: "error",
          metadataPhase: "unavailable",
          message: "Couldn’t load your accounts or networks. Try again.",
        });
      }
    } finally {
      if (kong) permission?.removeEventListener("abort", cancelMetadata);
      if (requestGeneration === generation.current) {
        metadataPort.current = undefined;
      }
    }
  }, [database, permission, stopWork]);

  useWrenFocusEffect(
    useCallback(() => {
      // Recreate this focus scope after an explicit refresh request.
      void revision;
      return startEarnReadLifecycle({
        getAppState: () => AppState.currentState,
        subscribeAppState: (listener) => {
          const subscription = AppState.addEventListener("change", listener);
          return () => subscription.remove();
        },
        subscribeAuthority: (listener) => {
          const unsubscribeAccount = subscribeToAccountRegistry(listener);
          const unsubscribeChain = subscribeToChainRegistry(listener);
          return () => {
            unsubscribeAccount();
            unsubscribeChain();
          };
        },
        invalidate: stopWork,
        load: () => void load(),
        suspend: () => {
          setState({
            ...INITIAL_STATE,
            metadataPhase: "suspended",
          });
        },
      });
    }, [load, revision, stopWork]),
  );

  const refresh = useCallback(() => {
    cachedMetadata.current = undefined;
    setRevision((current) => current + 1);
  }, []);

  const allowed = permission?.aborted === false;
  const metadata = allowed ? state.metadata : undefined;
  const view = useMemo(
    () => state.chains && createEarnReadOnlyCatalogView(state.chains, metadata),
    [state.chains, metadata],
  );
  return {
    ...state,
    view,
    metadata,
    metadataPhase: allowed
      ? state.metadataPhase
      : preferences
        ? ("paused" as const)
        : ("unavailable" as const),
    refresh,
  };
}
