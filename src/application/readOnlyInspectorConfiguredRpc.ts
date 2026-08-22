import type { SQLiteDatabase } from "expo-sqlite";

import { RpcRouter } from "../adapters/rpc/router";
import type { EvmChainConfig } from "../domain/chain";
import type { ReadOnlyInspectorRpcEvidenceRequest } from "../domain/readOnlyInspector";
import type { RpcReadSession } from "../ports/rpc";
import type { ReadOnlyInspectorConfiguredRpcPort } from "./readOnlyInspector";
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
  if (typeof value !== "string" || value.length > 66 || !QUANTITY.test(value)) {
    return false;
  }
  try {
    return BigInt(value) <= MAX_UINT256;
  } catch {
    return false;
  }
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

/**
 * The Inspector's sole network composition. It creates a short-lived router
 * from the database-authoritative chain snapshot, permits only an estimate for
 * the parser's normalized transaction projection, and discards all endpoint
 * and remote-error detail. A changed chain configuration invalidates the
 * observation before it reaches the screen.
 */
export function createReadOnlyInspectorConfiguredRpcPort(
  database: SQLiteDatabase,
  dependencies: ReadOnlyInspectorConfiguredRpcDependencies = DEFAULT_DEPENDENCIES,
): ReadOnlyInspectorConfiguredRpcPort {
  return Object.freeze({
    async readInspectionEvidence(
      request: ReadOnlyInspectorRpcEvidenceRequest,
      options: Readonly<{ readonly signal?: AbortSignal }>,
    ): Promise<unknown> {
      if (options.signal?.aborted) return unavailable();
      let router: InspectorRpcRouter | undefined;
      let session: RpcReadSession | undefined;
      const cancel = () => router?.cancelPending();
      options.signal?.addEventListener("abort", cancel, { once: true });
      try {
        const initial = await dependencies.readRegistry(database);
        const chain = initial.chains.find(
          (candidate) => candidate.id === request.chainId && candidate.enabled,
        );
        if (!chain || options.signal?.aborted) return unavailable();
        router = dependencies.createRouter(chain);
        session = await router.openReadSession(["eth_estimateGas"]);
        if (options.signal?.aborted) return unavailable();
        const gasUsed = await session.request("eth_estimateGas", [
          {
            data: request.data,
            from: request.from,
            to: request.to,
            type: request.type,
            value: request.value,
          },
        ]);
        if (options.signal?.aborted || !validQuantity(gasUsed))
          return unavailable();
        const current = await dependencies.readRegistry(database);
        const currentChain = current.chains.find(
          (candidate) => candidate.id === request.chainId,
        );
        if (!sameConfiguredChain(chain, currentChain)) return unavailable();
        return Object.freeze({ status: "succeeded" as const, gasUsed });
      } catch {
        return unavailable();
      } finally {
        options.signal?.removeEventListener("abort", cancel);
        session?.close();
        router?.cancelPending();
      }
    },
  });
}
