import {
  createUnverifiedErc20AssetDefinition,
  type Erc20AssetDefinition,
} from "./asset";
import type { Eip155ChainId } from "./chain";

export const REVIEWED_TOKEN_CATALOG_REVISION = 1;
export const REVIEWED_TOKEN_CATALOG_SOURCE =
  "wren-reviewed-static-catalog-2026-08-20";

export interface ReviewedTokenCatalogEntry {
  readonly definition: Erc20AssetDefinition;
  readonly catalogRevision: typeof REVIEWED_TOKEN_CATALOG_REVISION;
  readonly catalogSource: typeof REVIEWED_TOKEN_CATALOG_SOURCE;
}
const ethereumMainnet = [
  {
    chainId: "eip155:1",
    contractAddress: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
    name: "USD Coin",
    symbol: "USDC",
    decimals: 6,
  },
  {
    chainId: "eip155:1",
    contractAddress: "0xdAC17F958D2ee523a2206206994597C13D831ec7",
    name: "Tether USD",
    symbol: "USDT",
    decimals: 6,
  },
  {
    chainId: "eip155:1",
    contractAddress: "0x6B175474E89094C44Da98b954EedeAC495271d0F",
    name: "Dai Stablecoin",
    symbol: "DAI",
    decimals: 18,
  },
  {
    chainId: "eip155:1",
    contractAddress: "0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599",
    name: "Wrapped BTC",
    symbol: "WBTC",
    decimals: 8,
  },
] as const;

const entries = Object.freeze(
  ethereumMainnet.map((input) =>
    Object.freeze({
      definition: createUnverifiedErc20AssetDefinition(input),
      catalogRevision: REVIEWED_TOKEN_CATALOG_REVISION,
      catalogSource: REVIEWED_TOKEN_CATALOG_SOURCE,
    }),
  ),
);

/**
 * A deliberately small, bundled discovery candidate set. No account address
 * leaves the configured RPC boundary, and a candidate is displayed only after
 * an exact nonzero balanceOf observation. This is not arbitrary-token discovery.
 */
export function reviewedTokenCatalogForChain(
  chainId: Eip155ChainId,
): readonly ReviewedTokenCatalogEntry[] {
  return Object.freeze(
    entries.filter(({ definition }) => definition.chainId === chainId),
  );
}

export function findReviewedTokenCatalogEntry(
  chainId: Eip155ChainId,
  contractAddress: string,
): ReviewedTokenCatalogEntry | undefined {
  const key = contractAddress.toLowerCase();
  return entries.find(
    ({ definition }) =>
      definition.chainId === chainId &&
      definition.contractAddress.toLowerCase() === key,
  );
}
