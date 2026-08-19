import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";

import { RpcRouter } from "../adapters/rpc/router";
import type { Account } from "../domain/account";
import type { EvmChainConfig } from "../domain/chain";
import {
  nativeBalanceRequestIdentity,
  readNativeBalance,
  selectVisibleNativeBalanceState,
  type NativeBalanceRequestState,
} from "./nativeBalance";

/**
 * Reads only the selected account/network pair. Backgrounding cancels transport
 * work and clears the snapshot; foregrounding starts a fresh bounded request.
 */
export function useNativeBalance(
  account: Account | undefined,
  chain: EvmChainConfig | undefined,
  registryReady: boolean,
) {
  const currentIdentity = nativeBalanceRequestIdentity(
    account,
    chain,
    registryReady,
  );
  const [state, setState] = useState<NativeBalanceRequestState>({
    phase: "idle",
  });
  const [revision, setRevision] = useState(0);
  const generation = useRef(0);
  const activeRouter = useRef<RpcRouter | undefined>(undefined);

  const invalidate = useCallback(() => {
    generation.current += 1;
    activeRouter.current?.cancelPending();
    activeRouter.current = undefined;
    setState({ phase: "idle" });
  }, []);

  const load = useCallback(async () => {
    const requestGeneration = ++generation.current;
    activeRouter.current?.cancelPending();
    activeRouter.current = undefined;
    const identity = nativeBalanceRequestIdentity(
      account,
      chain,
      registryReady,
    );
    if (!identity || !account || !chain || AppState.currentState !== "active") {
      setState({ phase: "idle" });
      return;
    }

    const rpc = new RpcRouter({
      chainId: chain.id,
      endpoints: chain.rpcEndpoints,
    });
    activeRouter.current = rpc;
    setState({ phase: "loading", identity });
    try {
      const balance = await readNativeBalance(rpc, account, chain);
      if (
        requestGeneration === generation.current &&
        AppState.currentState === "active"
      ) {
        setState({ phase: "ready", identity, balance });
      }
    } catch {
      if (
        requestGeneration === generation.current &&
        AppState.currentState === "active"
      ) {
        setState({ phase: "error", identity });
      }
    } finally {
      if (requestGeneration === generation.current) {
        activeRouter.current = undefined;
      }
    }
  }, [account, chain, registryReady]);

  const refresh = useCallback(() => {
    setRevision((current) => current + 1);
  }, []);

  useEffect(() => {
    let mounted = true;
    void Promise.resolve().then(() => {
      if (!mounted) return;
      if (AppState.currentState === "active") void load();
      else invalidate();
    });

    const subscription = AppState.addEventListener("change", (nextState) => {
      if (nextState === "active") void load();
      else invalidate();
    });
    return () => {
      mounted = false;
      subscription.remove();
      generation.current += 1;
      activeRouter.current?.cancelPending();
      activeRouter.current = undefined;
    };
  }, [invalidate, load, revision]);

  return Object.freeze({
    ...selectVisibleNativeBalanceState(state, currentIdentity),
    refresh,
  });
}
