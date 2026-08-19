import type { SQLiteDatabase } from "expo-sqlite";

import { RpcAdapterError, RpcRouter } from "../adapters/rpc/router";
import {
  deleteCustomEvmChain,
  readEvmChainRegistry,
  saveEvmChainConfig,
  setEvmChainEnabled as persistChainEnabled,
  setSelectedEvmChain,
} from "../adapters/sqlite/chains";
import type { Eip155ChainId, EvmChainConfig } from "../domain/chain";
import { readPersistedVaultReconciliationSnapshot } from "./nativeSecretAccountAdmission";
import type { NativeAuthorityCoordinator } from "./nativeAuthorityCoordinator";

export interface ChainRegistrySnapshot {
  readonly chains: readonly EvmChainConfig[];
  readonly selected: EvmChainConfig;
}

export type ChainRegistryListener = () => void;

const listeners = new Set<ChainRegistryListener>();

/** Reads the database-authoritative chain configuration in one snapshot. */
export async function readChainRegistry(
  database: SQLiteDatabase,
): Promise<ChainRegistrySnapshot> {
  const snapshot = await readEvmChainRegistry(database);
  return Object.freeze({
    chains: Object.freeze(snapshot.chains),
    selected: snapshot.selected,
  });
}

/**
 * Registers a process-local refresh signal for mounted consumers. The signal
 * carries no state; consumers re-read the authoritative database snapshot.
 */
export function subscribeToChainRegistry(
  listener: ChainRegistryListener,
): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export async function selectHomeChain(
  database: SQLiteDatabase,
  nativeAuthority: NativeAuthorityCoordinator,
  id: Eip155ChainId,
): Promise<void> {
  await mutateAndNotify(database, nativeAuthority, () =>
    setSelectedEvmChain(database, id),
  );
}

export async function setChainEnabled(
  database: SQLiteDatabase,
  nativeAuthority: NativeAuthorityCoordinator,
  id: Eip155ChainId,
  enabled: boolean,
): Promise<void> {
  await mutateAndNotify(database, nativeAuthority, () =>
    persistChainEnabled(database, id, enabled),
  );
}

/** Verifies every enabled custom endpoint's chain identity before persistence. */
export async function verifyAndSaveCustomChain(
  database: SQLiteDatabase,
  nativeAuthority: NativeAuthorityCoordinator,
  chain: EvmChainConfig,
  signal?: AbortSignal,
): Promise<EvmChainConfig> {
  if (chain.source !== "custom") throw new RpcAdapterError("configuration");
  if (signal?.aborted) throw new RpcAdapterError("unavailable");
  const router = new RpcRouter({
    chainId: chain.id,
    endpoints: chain.rpcEndpoints,
  });
  const cancelProbe = () => router.cancelPending();
  signal?.addEventListener("abort", cancelProbe, { once: true });
  const health = await router
    .probe()
    .finally(() => signal?.removeEventListener("abort", cancelProbe));
  if (signal?.aborted) throw new RpcAdapterError("unavailable");
  const enabledIds = new Set(
    chain.rpcEndpoints
      .filter((endpoint) => endpoint.enabled)
      .map((endpoint) => endpoint.id),
  );
  if (
    router.getActiveEndpointId() === null ||
    health.some(
      (endpoint) =>
        enabledIds.has(endpoint.id) &&
        endpoint.status !== "active" &&
        endpoint.status !== "standby",
    )
  ) {
    throw new RpcAdapterError("unavailable");
  }
  return mutateAndNotify(database, nativeAuthority, () =>
    saveEvmChainConfig(database, chain),
  );
}

export async function deleteCustomChain(
  database: SQLiteDatabase,
  nativeAuthority: NativeAuthorityCoordinator,
  id: Eip155ChainId,
): Promise<void> {
  await mutateAndNotify(database, nativeAuthority, () =>
    deleteCustomEvmChain(database, id),
  );
}

async function mutateAndNotify<Result>(
  database: SQLiteDatabase,
  nativeAuthority: NativeAuthorityCoordinator,
  mutation: () => Promise<Result>,
): Promise<Result> {
  const transition = await nativeAuthority.beginLockedTransition();
  let committed = false;
  try {
    const result = await transition.mutate(async () => {
      const value = await mutation();
      committed = true;
      return value;
    });
    await transition.reconcileCommitted(() =>
      readPersistedVaultReconciliationSnapshot(database),
    );
    await transition.finish();
    return result;
  } catch (error) {
    try {
      await transition.abort();
    } catch {
      // The original mutation/reconciliation failure remains authoritative.
    }
    throw error;
  } finally {
    if (committed) notifyListeners();
  }
}

function notifyListeners(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // One mounted consumer must not prevent other consumers from refreshing.
    }
  }
}
