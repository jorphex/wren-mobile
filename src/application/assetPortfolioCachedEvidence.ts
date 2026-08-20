/** Identifies exactly which retained public observations are being shown. */
export type AssetPortfolioCachedEvidenceKind =
  "none" | "balances" | "prices" | "both";

export function assetPortfolioCachedEvidenceKind(
  balancesCached: boolean | undefined,
  pricesCached: boolean | undefined,
): AssetPortfolioCachedEvidenceKind {
  if (balancesCached && pricesCached) return "both";
  if (balancesCached) return "balances";
  if (pricesCached) return "prices";
  return "none";
}
