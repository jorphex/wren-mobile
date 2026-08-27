import { formatBaseUnits } from "../../domain/balance";
import type { Eip155ChainId } from "../../domain/chain";
import { findReviewedTokenCatalogEntry } from "../../domain/reviewedTokenCatalog";

/**
 * Formats immutable ERC-20 Activity facts without ever falling back to the
 * transaction's native call value. Reviewed metadata is local and pinned; an
 * unknown token remains exact in base units instead of being relabeled.
 */
export function activityTokenAmountLabel({
  amountBaseUnits,
  chainId,
  contractAddress,
}: Readonly<{
  amountBaseUnits: bigint;
  chainId: Eip155ChainId;
  contractAddress: string;
}>): string {
  const reviewed = findReviewedTokenCatalogEntry(chainId, contractAddress);
  if (!reviewed) return `${amountBaseUnits.toString()} token base units`;
  return `${formatBaseUnits(
    amountBaseUnits,
    reviewed.definition.decimals,
  )} ${reviewed.definition.symbol}`;
}
