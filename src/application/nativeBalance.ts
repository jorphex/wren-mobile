import type { Account } from "../domain/account";
import { computeRpcConfigFingerprint } from "../adapters/rpc/router";
import {
  createNativeBalanceSnapshot,
  type NativeBalanceSnapshot,
} from "../domain/balance";
import type { EvmChainConfig } from "../domain/chain";
import type { RpcPort } from "../ports/rpc";

export type NativeBalanceState =
  | { readonly phase: "idle" }
  | { readonly phase: "loading" }
  | { readonly phase: "ready"; readonly balance: NativeBalanceSnapshot }
  | { readonly phase: "error" };

export type NativeBalanceRequestState =
  | { readonly phase: "idle" }
  | { readonly phase: "loading"; readonly identity: string }
  | {
      readonly phase: "ready";
      readonly identity: string;
      readonly balance: NativeBalanceSnapshot;
    }
  | { readonly phase: "error"; readonly identity: string };

export function nativeBalanceRequestIdentity(
  account: Account | undefined,
  chain: EvmChainConfig | undefined,
  registryReady: boolean,
): string | undefined {
  if (!registryReady || !account || !chain) return;
  return JSON.stringify([
    account.id,
    account.address,
    chain.id,
    chain.nativeCurrency.symbol,
    chain.nativeCurrency.decimals,
    chain.rpcEndpoints.map((endpoint) => [
      endpoint.id,
      endpoint.url,
      endpoint.enabled,
    ]),
  ]);
}

/** Prevents an old account/network result from being painted under new labels. */
export function selectVisibleNativeBalanceState(
  state: NativeBalanceRequestState,
  currentIdentity: string | undefined,
): NativeBalanceState {
  if (state.phase === "idle" || state.identity !== currentIdentity) {
    return Object.freeze({ phase: "idle" });
  }
  if (state.phase === "ready") {
    return Object.freeze({ phase: "ready", balance: state.balance });
  }
  return Object.freeze({ phase: state.phase });
}

export async function readNativeBalance(
  rpc: RpcPort,
  account: Account,
  chain: EvmChainConfig,
  nowMs: () => number = Date.now,
): Promise<NativeBalanceSnapshot> {
  if (
    rpc.getChainId() !== chain.id ||
    rpc.getConfigFingerprint() !==
      computeRpcConfigFingerprint({
        chainId: chain.id,
        endpoints: chain.rpcEndpoints,
      })
  ) {
    throw new Error("RPC configuration does not match the balance request");
  }
  const quantity = await rpc.request("eth_getBalance", [
    account.address,
    "latest",
  ]);
  return createNativeBalanceSnapshot({
    address: account.address,
    chainId: chain.id,
    quantity,
    currencySymbol: chain.nativeCurrency.symbol,
    currencyDecimals: chain.nativeCurrency.decimals,
    block: "latest",
    retrievedAtMs: nowMs(),
  });
}
