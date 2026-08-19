import { readAssetPortfolioPrices } from "../adapters/defiLlama/assetPortfolioPrice";
import type { Erc20AssetDefinition } from "../domain/asset";
import type { AssetPortfolioPriceObservation } from "../domain/assetPortfolioPrice";
import type { EvmChainConfig } from "../domain/chain";
import {
  batchedAssetPortfolioPriceIdentity,
  createBatchedAssetPortfolioPricesReader,
  type BatchedAssetPortfolioPriceReadOptions,
  type BatchedAssetPortfolioPriceSnapshot,
  type BatchedAssetPortfolioPricesErrorCode,
  BatchedAssetPortfolioPricesError,
} from "./assetPortfolioPriceBatches";
import type { EnabledChainAssetPortfolio } from "./enabledAssetPortfolios";

export const ENABLED_ASSET_PRICE_CONCURRENCY = 2;
export const ENABLED_ASSET_PRICE_DEADLINE_MS = 30_000;

export type EnabledAssetPortfolioPriceChain =
  BatchedAssetPortfolioPriceSnapshot["chains"][number];
export type EnabledAssetPortfolioPricesSnapshot =
  BatchedAssetPortfolioPriceSnapshot;

export class EnabledAssetPortfolioPricesError extends BatchedAssetPortfolioPricesError {
  constructor(code: BatchedAssetPortfolioPricesErrorCode) {
    super(code);
    this.name = "EnabledAssetPortfolioPricesError";
  }
}

export type EnabledAssetPortfolioPriceReadOptions =
  BatchedAssetPortfolioPriceReadOptions;
export type EnabledAssetPortfolioPriceReader = (
  chain: EvmChainConfig,
  tokens: readonly Erc20AssetDefinition[],
  options: Readonly<{ signal: AbortSignal; nowMs: () => number }>,
) => Promise<AssetPortfolioPriceObservation>;

/** Identity contains only public chain and exact nonzero asset identifiers. */
export function enabledAssetPortfolioPriceIdentity(
  portfolios: readonly EnabledChainAssetPortfolio[] | undefined,
): string | undefined {
  return batchedAssetPortfolioPriceIdentity(portfolios);
}

/** Creates one globally bounded, failure-isolated quote reader. */
export function createEnabledAssetPortfolioPricesReader(
  readPrices: EnabledAssetPortfolioPriceReader,
) {
  const read = createBatchedAssetPortfolioPricesReader(
    readPrices,
    ENABLED_ASSET_PRICE_DEADLINE_MS,
  );
  return async function readEnabled(
    portfolios: readonly EnabledChainAssetPortfolio[],
    options: EnabledAssetPortfolioPriceReadOptions = {},
  ): Promise<EnabledAssetPortfolioPricesSnapshot> {
    try {
      return await read(portfolios, options);
    } catch (error) {
      if (error instanceof BatchedAssetPortfolioPricesError) {
        throw new EnabledAssetPortfolioPricesError(error.code);
      }
      throw error;
    }
  };
}

export const readEnabledAssetPortfolioPrices =
  createEnabledAssetPortfolioPricesReader(readAssetPortfolioPrices);
