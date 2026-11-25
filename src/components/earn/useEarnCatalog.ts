import { useCallback, useRef, useState } from "react";
import { AppState } from "react-native";

import { usePublicDatabase } from "../PublicDatabaseProvider";
import { createKongEarnCatalogMetadataAdapter } from "../../adapters/yearn/kongCatalog";
import {
  createEarnReadOnlyCatalogView,
  freshEarnCatalogMetadata,
  type EarnReadOnlyCatalogView,
} from "../../application/earnReadOnlyCatalog";
import { subscribeToChainRegistry } from "../../application/chainRegistry";
import { subscribeToAccountRegistry } from "../../application/accountRegistry";
import { readEarnReadAuthoritySnapshot } from "../../application/earnReadAuthority";
import { startEarnReadLifecycle } from "../../application/earnReadLifecycle";
import type { Account } from "../../domain/account";
import type {
  EarnCatalogMetadataEvidence,
  EarnCatalogMetadataPort,
} from "../../ports/earnCatalogMetadata";
import { useWrenFocusEffect } from "../useWrenFocusEffect";

export type EarnCatalogLoadPhase = "loading" | "ready" | "error";
export type EarnMetadataLoadPhase =
  "loading" | "ready" | "unavailable" | "suspended";

interface EarnCatalogState {
  readonly phase: EarnCatalogLoadPhase;
  readonly view: EarnReadOnlyCatalogView | undefined;
  readonly accounts: readonly Account[];
  readonly selectedAccount: Account | undefined;
  readonly metadataPhase: EarnMetadataLoadPhase;
  readonly metadata: EarnCatalogMetadataEvidence | undefined;
  readonly message: string | undefined;
}

const INITIAL_STATE: EarnCatalogState = Object.freeze({
  phase: "loading",
  view: undefined,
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
    const retainedMetadata = freshEarnCatalogMetadata(
      cachedMetadata.current,
      Date.now(),
    );
    const kong = createKongEarnCatalogMetadataAdapter();
    metadataPort.current = kong;
    setState({
      ...INITIAL_STATE,
      metadataPhase: "loading",
    });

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
          accounts,
          selectedAccount: authority.selectedAccount ?? undefined,
          metadataPhase: retainedMetadata ? "ready" : "loading",
          metadata: retainedMetadata,
          view: createEarnReadOnlyCatalogView(
            authority.chains,
            retainedMetadata,
          ),
          message: undefined,
        });
        return authority.chains;
      },
    );

    const metadataPromise = retainedMetadata
      ? Promise.resolve(retainedMetadata)
      : kong.fetch().catch(() => undefined);
    try {
      const [chains, metadata] = await Promise.all([
        localPromise,
        metadataPromise,
      ]);
      if (
        requestGeneration !== generation.current ||
        AppState.currentState !== "active" ||
        !chains
      ) {
        return;
      }
      cachedMetadata.current = metadata;
      setState((current) => ({
        ...current,
        metadataPhase: metadata ? "ready" : "unavailable",
        metadata,
        view: createEarnReadOnlyCatalogView(chains, metadata),
      }));
    } catch {
      safeCancelMetadata(kong);
      if (
        requestGeneration === generation.current &&
        AppState.currentState === "active"
      ) {
        setState({
          ...INITIAL_STATE,
          phase: "error",
          metadataPhase: "unavailable",
          message: "Accounts or network settings could not be loaded safely.",
        });
      }
    } finally {
      if (requestGeneration === generation.current) {
        metadataPort.current = undefined;
      }
    }
  }, [database, stopWork]);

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

  return {
    ...state,
    refresh,
  };
}
