import type { Eip155ChainId } from "./chain";

/**
 * Multicall3 publishes a deterministic address on many chains, but its deployer
 * key was compromised. Never infer support from that address alone: this policy
 * admits only chains whose exact runtime code hash is checked at the canonical
 * read anchor. All other chains remain absent until both that proof and an
 * equally pinned reviewed catalog source are admitted.
 */
export const REVIEWED_TOKEN_MULTICALL_POLICY_SOURCE = Object.freeze({
  commit: "b667d67ecfa5361a81e8f110234ce242613b0012",
  license: "MIT",
  locator:
    "https://github.com/mds1/multicall3/blob/b667d67ecfa5361a81e8f110234ce242613b0012/deployments.json",
});

export interface ReviewedTokenMulticallDeployment {
  readonly chainId: Eip155ChainId;
  readonly address: `0x${string}`;
  readonly runtimeCodeHash: `0x${string}`;
}

const deployments: readonly ReviewedTokenMulticallDeployment[] = Object.freeze([
  Object.freeze({
    chainId: "eip155:1",
    address: "0xcA11bde05977b3631167028862bE2a173976CA11",
    // keccak256(eth_getCode(address, latest)) independently captured for mainnet.
    runtimeCodeHash:
      "0xd5c15df687b16f2ff992fc8d767b4216323184a2bbc6ee2f9c398c318e770891",
  }),
  Object.freeze({
    chainId: "eip155:10",
    address: "0xcA11bde05977b3631167028862bE2a173976CA11",
    // Independently captured from the configured built-in Optimism RPC.
    runtimeCodeHash:
      "0xd5c15df687b16f2ff992fc8d767b4216323184a2bbc6ee2f9c398c318e770891",
  }),
  Object.freeze({
    chainId: "eip155:8453",
    address: "0xcA11bde05977b3631167028862bE2a173976CA11",
    // Independently captured from the configured built-in Base RPC.
    runtimeCodeHash:
      "0xd5c15df687b16f2ff992fc8d767b4216323184a2bbc6ee2f9c398c318e770891",
  }),
  Object.freeze({
    chainId: "eip155:42161",
    address: "0xcA11bde05977b3631167028862bE2a173976CA11",
    // Independently captured from the configured built-in Arbitrum RPC.
    runtimeCodeHash:
      "0xd5c15df687b16f2ff992fc8d767b4216323184a2bbc6ee2f9c398c318e770891",
  }),
  Object.freeze({
    chainId: "eip155:137",
    address: "0xcA11bde05977b3631167028862bE2a173976CA11",
    // Independently captured from the configured built-in Polygon RPC.
    runtimeCodeHash:
      "0xd5c15df687b16f2ff992fc8d767b4216323184a2bbc6ee2f9c398c318e770891",
  }),
]);

export function reviewedTokenMulticallForChain(
  chainId: Eip155ChainId,
): ReviewedTokenMulticallDeployment | undefined {
  return deployments.find((deployment) => deployment.chainId === chainId);
}
