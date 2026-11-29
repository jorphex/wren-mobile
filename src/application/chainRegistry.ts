import type { SQLiteDatabase } from "expo-sqlite";

import { RpcAdapterError, RpcRouter } from "../adapters/rpc/router";
import {
  deleteCustomEvmChain,
  readEvmChainRegistry,
  recordSigningRpcQualification,
  saveEvmChainConfig,
  setEvmChainEnabled as persistChainEnabled,
  setSelectedEvmChain,
} from "../adapters/sqlite/chains";
import type { Eip155ChainId, EvmChainConfig } from "../domain/chain";
import {
  chainSigningProfile,
  type ChainSigningProfile,
} from "../domain/chainSigningProfiles";
import { readPersistedVaultReconciliationSnapshot } from "./nativeSecretAccountAdmission";
import type { NativeAuthorityCoordinator } from "./nativeAuthorityCoordinator";
import { qualifySigningRpc } from "./signingReadSession";

export interface ChainRegistrySnapshot {
  readonly chains: readonly EvmChainConfig[];
  readonly selected: EvmChainConfig;
}

export type ChainRegistryListener = (origin?: unknown) => void;
export type ChainRegistryCommitNotification = (origin?: unknown) => void;
type RetireSigningProfile = (chainId: Eip155ChainId) => Promise<void>;

const listeners = new Set<ChainRegistryListener>();
let lastPresentationSnapshot: ChainRegistrySnapshot | undefined;
let signingProfilePublication = Promise.resolve();

/** Join the native profile and SQLite proof from one completed publication. */
export async function readWithSigningProfiles<Result>(
  read: () => Promise<Result>,
): Promise<Result> {
  for (;;) {
    const publication = signingProfilePublication;
    await publication;
    const result = await read();
    if (publication === signingProfilePublication) return result;
  }
}

/** Last validated in-process snapshot for avoiding a route-transition flash. */
export function peekChainRegistryPresentationSnapshot():
  ChainRegistrySnapshot | undefined {
  return lastPresentationSnapshot;
}

/** Reads the database-authoritative chain configuration in one snapshot. */
export async function readChainRegistry(
  database: SQLiteDatabase,
): Promise<ChainRegistrySnapshot> {
  const snapshot = await readEvmChainRegistry(database);
  const validated = Object.freeze({
    chains: Object.freeze(snapshot.chains),
    selected: snapshot.selected,
  });
  lastPresentationSnapshot = validated;
  return validated;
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

/** Holds one registry refresh until the route that committed it has settled. */
export function createDeferredChainRegistryNotification(): Readonly<{
  defer(origin?: unknown): void;
  flush(): void;
}> {
  let pending = false;
  let pendingOrigin: unknown;
  return Object.freeze({
    defer(origin?: unknown) {
      pending = true;
      pendingOrigin = origin;
    },
    flush() {
      if (!pending) return;
      pending = false;
      const origin = pendingOrigin;
      pendingOrigin = undefined;
      notifyChainRegistryChanged(origin);
    },
  });
}

/** Selects the active chain and reports whether its persisted ID changed. */
export async function selectActiveChain(
  database: SQLiteDatabase,
  nativeAuthority: NativeAuthorityCoordinator,
  id: Eip155ChainId,
  options?: Readonly<{ origin?: unknown; beforeCommit?: () => void }>,
): Promise<boolean> {
  let changed = false;
  return mutateAndNotify(
    database,
    nativeAuthority,
    async () => {
      changed = await setSelectedEvmChain(database, id, options?.beforeCommit);
      return changed;
    },
    options?.origin,
    (origin) => {
      if (changed) notifyChainRegistryChanged(origin);
    },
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
  retireSigningProfile: RetireSigningProfile,
  signal?: AbortSignal,
  notificationOrigin?: unknown,
  notifyCommitted: ChainRegistryCommitNotification = notifyChainRegistryChanged,
): Promise<EvmChainConfig> {
  if (chain.source !== "custom") throw new RpcAdapterError("configuration");
  await verifyReachableChainConfig(chain, signal);
  return mutateAndNotify(
    database,
    nativeAuthority,
    () => {
      if (signal?.aborted) throw new RpcAdapterError("unavailable");
      return saveEvmChainConfig(database, chain, {
        beforeCreate: async (id) => {
          await retireSigningProfile(id);
          if (signal?.aborted) throw new RpcAdapterError("unavailable");
        },
      });
    },
    notificationOrigin,
    notifyCommitted,
  );
}

export async function verifyAndSaveChainEndpoints(
  database: SQLiteDatabase,
  nativeAuthority: NativeAuthorityCoordinator,
  expected: EvmChainConfig,
  edited: EvmChainConfig,
  signal?: AbortSignal,
  options?: Readonly<{
    qualifyForSigning?: boolean;
    notifyCommitted?: ChainRegistryCommitNotification;
  }>,
): Promise<EvmChainConfig> {
  if (!sameChainIdentity(expected, edited)) {
    throw new RpcAdapterError("configuration");
  }
  await verifyReachableChainConfig(edited, signal);
  const profile = options?.qualifyForSigning
    ? chainSigningProfile(edited.id)
    : undefined;
  const qualification = profile?.operations.length
    ? await qualifySigningRpc(edited, profile, signal)
    : undefined;
  if (signal?.aborted) throw new RpcAdapterError("unavailable");
  return mutateAndNotify(
    database,
    nativeAuthority,
    async () => {
      const current = (await readEvmChainRegistry(database)).chains.find(
        ({ id }) => id === expected.id,
      );
      if (signal?.aborted) throw new RpcAdapterError("unavailable");
      if (!current || !sameChainConfig(current, expected)) {
        throw new RpcAdapterError("configuration");
      }
      const currentQualification =
        qualification && chainSigningProfile(edited.id) === profile
          ? qualification
          : undefined;
      return saveEvmChainConfig(database, edited, {
        ...(currentQualification
          ? { qualification: currentQualification }
          : {}),
      });
    },
    undefined,
    options?.notifyCommitted,
  );
}

export async function verifyConfiguredSigningRpc(
  database: SQLiteDatabase,
  nativeAuthority: NativeAuthorityCoordinator,
  expected: EvmChainConfig,
  profile: ChainSigningProfile,
  signal: AbortSignal,
  installProfile?: () => Promise<() => void>,
): Promise<boolean> {
  const qualification = await qualifySigningRpc(expected, profile, signal);
  if (!qualification) return false;
  await mutateAndNotify(database, nativeAuthority, async () => {
    const current = (await readEvmChainRegistry(database)).chains.find(
      ({ id }) => id === expected.id,
    );
    if (signal.aborted) throw new RpcAdapterError("unavailable");
    if (
      !current ||
      !sameChainConfig(current, expected) ||
      (!installProfile && chainSigningProfile(expected.id) !== profile)
    ) {
      throw new RpcAdapterError("configuration");
    }
    let finishPublication: (() => void) | undefined;
    if (installProfile) {
      signingProfilePublication = new Promise<void>((resolve) => {
        finishPublication = resolve;
      });
    }
    let publishProfile: (() => void) | undefined;
    let proofSaved = false;
    try {
      publishProfile = await installProfile?.();
      await recordSigningRpcQualification(database, qualification);
      proofSaved = true;
    } finally {
      try {
        publishProfile?.();
      } finally {
        finishPublication?.();
      }
      if (publishProfile && !proofSaved) notifyChainRegistryChanged();
    }
  });
  return true;
}

async function verifyReachableChainConfig(
  chain: EvmChainConfig,
  signal?: AbortSignal,
): Promise<void> {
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
}

function sameChainIdentity(
  left: EvmChainConfig,
  right: EvmChainConfig,
): boolean {
  return (
    left.id === right.id &&
    left.name === right.name &&
    left.source === right.source &&
    left.enabled === right.enabled &&
    left.testnet === right.testnet &&
    left.explorer === right.explorer &&
    left.nativeCurrency.name === right.nativeCurrency.name &&
    left.nativeCurrency.symbol === right.nativeCurrency.symbol &&
    left.nativeCurrency.decimals === right.nativeCurrency.decimals
  );
}

function sameChainConfig(left: EvmChainConfig, right: EvmChainConfig): boolean {
  return (
    sameChainIdentity(left, right) &&
    left.rpcEndpoints.length === right.rpcEndpoints.length &&
    left.rpcEndpoints.every((endpoint, index) => {
      const candidate = right.rpcEndpoints[index];
      return (
        candidate?.id === endpoint.id &&
        candidate.url === endpoint.url &&
        candidate.enabled === endpoint.enabled
      );
    })
  );
}

export async function deleteCustomChain(
  database: SQLiteDatabase,
  nativeAuthority: NativeAuthorityCoordinator,
  id: Eip155ChainId,
  retireSigningProfile: RetireSigningProfile,
): Promise<void> {
  await mutateAndNotify(database, nativeAuthority, async () => {
    await deleteCustomEvmChain(database, id);
    try {
      await retireSigningProfile(id);
    } catch {
      // Startup and registration retry retirement after a committed deletion.
    }
  });
}

async function mutateAndNotify<Result>(
  database: SQLiteDatabase,
  nativeAuthority: NativeAuthorityCoordinator,
  mutation: () => Promise<Result>,
  notificationOrigin?: unknown,
  notifyCommitted: ChainRegistryCommitNotification = notifyChainRegistryChanged,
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
    if (committed) notifyCommitted(notificationOrigin);
  }
}

/**
 * Publishes a database change that another application-owned coordinator has
 * already committed. Persistence adapters must not import this module.
 */
export function notifyChainRegistryChanged(origin?: unknown): void {
  for (const listener of listeners) {
    try {
      listener(origin);
    } catch {
      // One mounted consumer must not prevent other consumers from refreshing.
    }
  }
}
