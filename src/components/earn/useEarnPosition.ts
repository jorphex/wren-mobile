import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AppState } from "react-native";

import { usePublicDatabase } from "../PublicDatabaseProvider";
import { RpcRouter } from "../../adapters/rpc/router";
import { subscribeToChainRegistry } from "../../application/chainRegistry";
import {
  createEarnPositionAuthority,
  hasCurrentEarnPositionAuthority,
  isEarnPositionSnapshotCurrent,
  sameEarnPositionAuthority,
  type EarnPositionAuthority,
} from "../../application/earnReadAuthority";
import { startEarnReadLifecycle } from "../../application/earnReadLifecycle";
import {
  readEarnVaultPosition,
  type EarnVaultPositionErrorCode,
} from "../../application/earnVaultPosition";
import type { Account } from "../../domain/account";
import type { EvmChainConfig } from "../../domain/chain";
import type { EarnVaultPositionSnapshot } from "../../domain/earnPosition";
import { useWrenFocusEffect } from "../useWrenFocusEffect";

export type EarnPositionState =
  | Readonly<{ phase: "no-account" }>
  | Readonly<{ phase: "network-unavailable" }>
  | Readonly<{ phase: "suspended" }>
  | Readonly<{ phase: "loading" }>
  | Readonly<{ phase: "ready"; snapshot: EarnVaultPositionSnapshot }>
  | Readonly<{
      phase: "error";
      code: EarnVaultPositionErrorCode | "unavailable";
    }>;

interface BoundEarnPositionState {
  readonly authority: EarnPositionAuthority | undefined;
  readonly value: EarnPositionState;
}

function initialState(
  account: Account | undefined,
  chain: EvmChainConfig | null,
): EarnPositionState {
  return account
    ? chain?.enabled
      ? { phase: "loading" }
      : { phase: "network-unavailable" }
    : { phase: "no-account" };
}

/** Reads one vault only while its detail route is focused and foregrounded. */
export function useEarnPosition(
  account: Account | undefined,
  chain: EvmChainConfig | null,
  vaultId: string,
) {
  const database = usePublicDatabase();
  const authority = useMemo(() => {
    if (!account || !chain?.enabled) return undefined;
    try {
      return createEarnPositionAuthority(account, chain, vaultId);
    } catch {
      return undefined;
    }
  }, [account, chain, vaultId]);
  const [boundState, setBoundState] = useState<BoundEarnPositionState>(() =>
    Object.freeze({
      authority,
      value: initialState(account, chain),
    }),
  );
  const [revision, setRevision] = useState(0);
  const generation = useRef(0);
  const abortController = useRef<AbortController | undefined>(undefined);

  const stopWork = useCallback(() => {
    generation.current += 1;
    abortController.current?.abort();
    abortController.current = undefined;
  }, []);

  const load = useCallback(async () => {
    stopWork();
    if (AppState.currentState !== "active") {
      setBoundState({ authority, value: { phase: "suspended" } });
      return;
    }
    if (!account) {
      setBoundState({ authority: undefined, value: { phase: "no-account" } });
      return;
    }
    if (!chain?.enabled) {
      setBoundState({
        authority: undefined,
        value: { phase: "network-unavailable" },
      });
      return;
    }
    if (!authority) {
      setBoundState({
        authority: undefined,
        value: { phase: "error", code: "unavailable" },
      });
      return;
    }

    const requestGeneration = generation.current;
    const controller = new AbortController();
    abortController.current = controller;
    setBoundState({ authority, value: { phase: "loading" } });
    try {
      const rpc = new RpcRouter({
        chainId: chain.id,
        endpoints: chain.rpcEndpoints,
      });
      const snapshot = await readEarnVaultPosition(
        rpc,
        account,
        chain,
        vaultId,
        { signal: controller.signal },
      );
      const authorityStillCurrent = await hasCurrentEarnPositionAuthority(
        database,
        authority,
      );
      const requestStillLive =
        requestGeneration === generation.current &&
        !controller.signal.aborted &&
        AppState.currentState === "active";
      if (
        requestStillLive &&
        (!authorityStillCurrent ||
          !isEarnPositionSnapshotCurrent(snapshot, authority, authority))
      ) {
        // Never leave a completed stale-authority read looking live (or
        // indefinitely loading). The error contains no position evidence.
        setBoundState({
          authority,
          value: { phase: "error", code: "unavailable" },
        });
        return;
      }
      if (requestStillLive) {
        setBoundState({
          authority,
          value: { phase: "ready", snapshot },
        });
      }
    } catch (error) {
      if (
        requestGeneration === generation.current &&
        !controller.signal.aborted &&
        AppState.currentState === "active"
      ) {
        const code =
          error &&
          typeof error === "object" &&
          "code" in error &&
          typeof error.code === "string"
            ? (error.code as EarnVaultPositionErrorCode)
            : "unavailable";
        setBoundState({ authority, value: { phase: "error", code } });
      }
    } finally {
      if (requestGeneration === generation.current) {
        abortController.current = undefined;
      }
    }
  }, [account, authority, chain, database, stopWork, vaultId]);

  useLayoutEffect(() => {
    // Abort the prior identity during the same commit that changes account,
    // chain configuration, or vault route. Render projection below already
    // withholds its evidence before this effect runs.
    stopWork();
  }, [authority?.identity, stopWork]);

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
        subscribeAuthority: subscribeToChainRegistry,
        reloadOnAuthorityChange: false,
        invalidate: stopWork,
        load: () => void load(),
        suspend: (reason) => {
          setBoundState({
            authority: reason === "background" ? authority : undefined,
            value:
              reason === "background"
                ? { phase: "suspended" }
                : { phase: "loading" },
          });
        },
      });
    }, [authority, load, revision, stopWork]),
  );

  const refresh = useCallback(() => setRevision((current) => current + 1), []);
  const visibleState =
    sameEarnPositionAuthority(boundState.authority, authority) &&
    (boundState.value.phase !== "ready" ||
      (authority !== undefined &&
        isEarnPositionSnapshotCurrent(
          boundState.value.snapshot,
          boundState.authority as EarnPositionAuthority,
          authority,
        )))
      ? boundState.value
      : initialState(account, chain);
  return Object.freeze({ ...visibleState, refresh });
}
