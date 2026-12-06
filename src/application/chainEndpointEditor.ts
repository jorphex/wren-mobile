import {
  createEvmChain,
  type EvmChainConfig,
  type EvmRpcEndpoint,
} from "../domain/chain";

export const MAX_CHAIN_ENDPOINTS = 5;

export type ChainEndpointValidationCode =
  "invalid-count" | "no-enabled-endpoint" | "duplicate-url";

export class ChainEndpointValidationError extends Error {
  constructor(
    readonly code: ChainEndpointValidationCode,
    message: string,
  ) {
    super(message);
    this.name = "ChainEndpointValidationError";
  }
}

export function nextRpcEndpointId(
  endpoints: readonly EvmRpcEndpoint[],
): string {
  const used = new Set(endpoints.map(({ id }) => id));
  for (let number = 1; number <= MAX_CHAIN_ENDPOINTS + 1; number += 1) {
    const id = `rpc-custom-${number}`;
    if (!used.has(id)) return id;
  }
  throw new Error("RPC endpoint capacity reached");
}

export function buildEndpointEditedChain(
  original: EvmChainConfig,
  endpoints: readonly EvmRpcEndpoint[],
): EvmChainConfig {
  if (endpoints.length < 1 || endpoints.length > MAX_CHAIN_ENDPOINTS) {
    throw new ChainEndpointValidationError(
      "invalid-count",
      "A network needs between one and five RPC endpoints",
    );
  }
  if (!endpoints.some(({ enabled }) => enabled)) {
    throw new ChainEndpointValidationError(
      "no-enabled-endpoint",
      "At least one RPC endpoint must remain enabled",
    );
  }
  const urls = new Set<string>();
  for (const endpoint of endpoints) {
    const key = endpoint.url.toLowerCase();
    if (urls.has(key)) {
      throw new ChainEndpointValidationError(
        "duplicate-url",
        "RPC endpoint URLs must be unique",
      );
    }
    urls.add(key);
  }
  return createEvmChain({
    id: original.id,
    name: original.name,
    nativeCurrency: original.nativeCurrency,
    ...(original.explorer ? { explorer: original.explorer } : {}),
    rpcEndpoints: endpoints,
    source: original.source,
    enabled: original.enabled,
    testnet: original.testnet,
  });
}

export function moveRpcEndpoint(
  endpoints: readonly EvmRpcEndpoint[],
  index: number,
  offset: -1 | 1,
): readonly EvmRpcEndpoint[] {
  const target = index + offset;
  if (
    index < 0 ||
    index >= endpoints.length ||
    target < 0 ||
    target >= endpoints.length
  ) {
    return endpoints;
  }
  const moved = [...endpoints];
  const [endpoint] = moved.splice(index, 1);
  if (!endpoint) return endpoints;
  moved.splice(target, 0, endpoint);
  return Object.freeze(moved);
}
