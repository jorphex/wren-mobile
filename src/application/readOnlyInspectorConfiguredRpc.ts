import type { SQLiteDatabase } from "expo-sqlite";

import { RpcRouter } from "../adapters/rpc/router";
import type { EvmChainConfig } from "../domain/chain";
import type { ReadOnlyInspectorRpcEvidenceRequest } from "../domain/readOnlyInspector";
import {
  parseRpcTransactionSimulation,
  RpcSimulationFailedError,
} from "../domain/rpcEvidence";
import type { RpcReadSession } from "../ports/rpc";
import type {
  ReadOnlyInspectorConfiguredRpcEvidence,
  ReadOnlyInspectorConfiguredRpcPort,
} from "./readOnlyInspector";
import { readChainRegistry, type ChainRegistrySnapshot } from "./chainRegistry";

const QUANTITY = /^0x(?:0|[1-9a-f][0-9a-f]*)$/u;
const MAX_UINT256 = (1n << 256n) - 1n;

function sameConfiguredChain(
  left: EvmChainConfig,
  right: EvmChainConfig | undefined,
): boolean {
  if (!right) return false;
  return (
    left.id === right.id &&
    left.enabled === right.enabled &&
    JSON.stringify(left.rpcEndpoints) === JSON.stringify(right.rpcEndpoints)
  );
}

function validQuantity(value: unknown): value is `0x${string}` {
  return (
    typeof value === "string" &&
    value.length <= 66 &&
    QUANTITY.test(value) &&
    BigInt(value) <= MAX_UINT256
  );
}

function unavailable() {
  return Object.freeze({
    status: "unavailable" as const,
    reason: "Configured RPC evidence is unavailable",
  });
}

interface InspectorRpcRouter {
  openReadSession(allowedMethods: readonly string[]): Promise<RpcReadSession>;
  cancelPending(): void;
}

export interface ReadOnlyInspectorConfiguredRpcDependencies {
  readonly readRegistry: (
    database: SQLiteDatabase,
  ) => Promise<ChainRegistrySnapshot>;
  readonly createRouter: (chain: EvmChainConfig) => InspectorRpcRouter;
}

const DEFAULT_DEPENDENCIES: ReadOnlyInspectorConfiguredRpcDependencies =
  Object.freeze({
    readRegistry: readChainRegistry,
    createRouter: (chain: EvmChainConfig) =>
      new RpcRouter({
        chainId: chain.id,
        endpoints: chain.rpcEndpoints,
        readSessionTimeoutMs: 10_000,
      }),
  });

async function readEvidence(
  router: InspectorRpcRouter,
  request: ReadOnlyInspectorRpcEvidenceRequest,
  signal: AbortSignal | undefined,
): Promise<ReadOnlyInspectorConfiguredRpcEvidence> {
  const call = {
    data: request.data,
    from: request.from,
    to: request.to,
    type: request.type,
    value: request.value,
    ...(request.gas && { gas: request.gas }),
  };
  const withinGasLimit = (gasUsed: `0x${string}`) =>
    request.gas === undefined || BigInt(gasUsed) <= BigInt(request.gas);
  let simulationSession: RpcReadSession | undefined;
  try {
    simulationSession = await router.openReadSession(["eth_simulateV1"]);
    if (signal?.aborted) return unavailable();
    const result = await simulationSession.request("eth_simulateV1", [
      {
        blockStateCalls: [{ calls: [call] }],
        traceTransfers: true,
        validation: false,
      },
      "latest",
    ]);
    if (signal?.aborted) return unavailable();
    const { gasUsed, balanceChanges } = parseRpcTransactionSimulation(
      result,
      request.to === null,
      request.from,
    );
    if (!withinGasLimit(gasUsed)) return unavailable();
    return {
      status: "succeeded",
      gasUsed,
      ...(balanceChanges && { simulation: balanceChanges }),
    };
  } catch (error) {
    if (error instanceof RpcSimulationFailedError) {
      return {
        status: "reverted",
        reason: "The configured RPC reports that the simulated call failed.",
      };
    }
    // Unavailable simulation may close its read session. Estimate separately.
  } finally {
    simulationSession?.close();
  }

  if (signal?.aborted) return unavailable();
  const estimateSession = await router.openReadSession(["eth_estimateGas"]);
  try {
    if (signal?.aborted) return unavailable();
    const gasUsed = await estimateSession.request("eth_estimateGas", [call]);
    return validQuantity(gasUsed) && withinGasLimit(gasUsed)
      ? { status: "succeeded", gasUsed }
      : unavailable();
  } finally {
    estimateSession.close();
  }
}

/** Read on the database-configured chain and invalidate evidence if its RPCs change. */
export function createReadOnlyInspectorConfiguredRpcPort(
  database: SQLiteDatabase,
  dependencies: ReadOnlyInspectorConfiguredRpcDependencies = DEFAULT_DEPENDENCIES,
): ReadOnlyInspectorConfiguredRpcPort {
  return Object.freeze({
    async readInspectionEvidence(
      request: ReadOnlyInspectorRpcEvidenceRequest,
      options: Readonly<{ readonly signal?: AbortSignal }>,
    ): Promise<ReadOnlyInspectorConfiguredRpcEvidence> {
      if (options.signal?.aborted) return unavailable();
      let router: InspectorRpcRouter | undefined;
      const cancel = () => router?.cancelPending();
      options.signal?.addEventListener("abort", cancel, { once: true });
      try {
        const initial = await dependencies.readRegistry(database);
        const chain = initial.chains.find(
          (candidate) => candidate.id === request.chainId && candidate.enabled,
        );
        if (!chain || options.signal?.aborted) return unavailable();
        router = dependencies.createRouter(chain);
        const result = await readEvidence(router, request, options.signal);
        if (options.signal?.aborted) return unavailable();
        const current = await dependencies.readRegistry(database);
        const currentChain = current.chains.find(
          (candidate) => candidate.id === request.chainId,
        );
        if (
          options.signal?.aborted ||
          !sameConfiguredChain(chain, currentChain)
        )
          return unavailable();
        return Object.freeze(result);
      } catch {
        return unavailable();
      } finally {
        options.signal?.removeEventListener("abort", cancel);
        router?.cancelPending();
      }
    },
  });
}
