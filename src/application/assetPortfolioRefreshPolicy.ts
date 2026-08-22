import type { AssetPortfolioSnapshot } from "./assetPortfolio";
import type { EnabledAssetPortfoliosSnapshot } from "./enabledAssetPortfolios";

export const ASSET_PORTFOLIO_REVISIT_FRESHNESS_MS = 30_000;

function requestedErc20AssetIds(
  requestedAssetIds: readonly string[],
): readonly string[] {
  return requestedAssetIds.filter((assetId) => assetId.includes("/erc20:"));
}

function isFresh(refreshedAtMs: number, nowMs: number): boolean {
  return (
    Number.isSafeInteger(refreshedAtMs) &&
    Number.isSafeInteger(nowMs) &&
    nowMs >= refreshedAtMs &&
    nowMs - refreshedAtMs < ASSET_PORTFOLIO_REVISIT_FRESHNESS_MS
  );
}

/** Normal focus reuse is allowed only for a fresh page that covered the visible token page. */
export function selectedPortfolioNeedsRefresh(
  portfolio: AssetPortfolioSnapshot,
  requestedAssetIds: readonly string[],
  force: boolean,
  nowMs = Date.now(),
): boolean {
  if (force || !isFresh(portfolio.refreshedAtMs, nowMs)) return true;
  const scheduled = new Set(portfolio.balanceCoverage.scheduledAssetIds);
  return requestedErc20AssetIds(requestedAssetIds).some(
    (assetId) => !scheduled.has(assetId),
  );
}

/** Enabled-scope coverage is the union of exact per-chain successful observations. */
export function enabledPortfolioNeedsRefresh(
  portfolio: EnabledAssetPortfoliosSnapshot,
  requestedAssetIds: readonly string[],
  force: boolean,
  nowMs = Date.now(),
): boolean {
  if (force || !isFresh(portfolio.refreshedAtMs, nowMs)) return true;
  const scheduled = new Set(
    portfolio.chains.flatMap(
      (chain) => chain.balanceCoverage.scheduledAssetIds,
    ),
  );
  return requestedErc20AssetIds(requestedAssetIds).some(
    (assetId) => !scheduled.has(assetId),
  );
}
