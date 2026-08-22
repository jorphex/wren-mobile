import {
  assetPortfolioTokenDefinition,
  type AssetBalanceState,
  type AssetPortfolioSnapshot,
  type AssetPortfolioToken,
  type AnchoredNativeBalanceSnapshot,
} from "./assetPortfolio";
import type {
  EnabledAssetPortfoliosSnapshot,
  EnabledChainAssetPortfolio,
} from "./enabledAssetPortfolios";

export interface AssetPortfolioMergeResult<Snapshot> {
  readonly portfolio: Snapshot;
  /** At least one prior ready observation survived because this page did not cover it. */
  readonly stale: boolean;
}

interface BalancePage {
  readonly nativeBalance: AssetBalanceState<AnchoredNativeBalanceSnapshot>;
  readonly tokens: readonly AssetPortfolioToken[];
  readonly balanceCoverage: AssetPortfolioSnapshot["balanceCoverage"];
}

function mergeBalancePage(
  previous: BalancePage,
  next: BalancePage,
): Readonly<{
  nativeBalance: BalancePage["nativeBalance"];
  tokens: readonly AssetPortfolioToken[];
  stale: boolean;
}> {
  const covered = new Set(next.balanceCoverage.assetIds);
  const previousTokens = new Map(
    previous.tokens.map((token) => [
      assetPortfolioTokenDefinition(token).assetId,
      token,
    ]),
  );
  let stale = false;
  const tokens = next.tokens.map((nextToken) => {
    const assetId = assetPortfolioTokenDefinition(nextToken).assetId;
    const prior = previousTokens.get(assetId);
    previousTokens.delete(assetId);
    if (
      nextToken.balance.phase === "ready" ||
      covered.has(assetId) ||
      prior?.balance.phase !== "ready"
    ) {
      return nextToken;
    }
    stale = true;
    return prior;
  });
  for (const [assetId, prior] of previousTokens) {
    // A covered catalog token omitted by the next page has an exact zero balance.
    if (covered.has(assetId)) continue;
    if (prior.balance.phase === "ready") stale = true;
    tokens.push(prior);
  }
  const nativeBalance =
    next.nativeBalance.phase === "ready" ||
    next.balanceCoverage.native ||
    previous.nativeBalance.phase !== "ready"
      ? next.nativeBalance
      : (() => {
          stale = true;
          return previous.nativeBalance;
        })();
  return Object.freeze({ nativeBalance, tokens: Object.freeze(tokens), stale });
}

/** Same-authority paging replaces covered observations and retains only honest stale fallback. */
export function mergeAssetPortfolioPages(
  previous: AssetPortfolioSnapshot,
  next: AssetPortfolioSnapshot,
): AssetPortfolioMergeResult<AssetPortfolioSnapshot> {
  const merged = mergeBalancePage(previous, next);
  return Object.freeze({
    portfolio: Object.freeze({
      ...next,
      nativeBalance: merged.nativeBalance,
      tokens: merged.tokens,
    }),
    stale: merged.stale,
  });
}

/** Applies the same exact coverage rule independently to every enabled chain. */
export function mergeEnabledPortfolioPages(
  previous: EnabledAssetPortfoliosSnapshot,
  next: EnabledAssetPortfoliosSnapshot,
): AssetPortfolioMergeResult<EnabledAssetPortfoliosSnapshot> {
  const previousByChain = new Map(
    previous.chains.map((chain) => [chain.chain.id, chain]),
  );
  let stale = false;
  const chains = next.chains.map((nextChain): EnabledChainAssetPortfolio => {
    const prior = previousByChain.get(nextChain.chain.id);
    if (!prior) return nextChain;
    const merged = mergeBalancePage(prior, nextChain);
    if (merged.stale) stale = true;
    return Object.freeze({
      ...nextChain,
      nativeBalance: merged.nativeBalance,
      tokens: merged.tokens,
    });
  });
  return Object.freeze({
    portfolio: Object.freeze({ ...next, chains: Object.freeze(chains) }),
    stale,
  });
}
