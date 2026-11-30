import type { TransactionReplacementAttempt } from "../../adapters/sqlite/transactionReplacement";
import type { ActivityDetail } from "../../application/activityDetail";
import { formatBaseUnits } from "../../domain/balance";
import type { Eip155ChainId } from "../../domain/chain";
import { findReviewedTokenCatalogEntry } from "../../domain/reviewedTokenCatalog";
import { compactAddress } from "../../design/addressPresentation";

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

type TokenPresentation = Readonly<{ decimals: number; symbol: string }>;

export function activityAssetChangePresentation(
  detail: ActivityDetail,
  tokenPresentation?: TokenPresentation,
  maskedValue?: string,
  replacement?: Pick<
    TransactionReplacementAttempt,
    "state" | "replacementKind"
  >,
) {
  const { local, balanceChanges } = detail;
  // The native-transfer envelope has empty calldata and no access list. At
  // 21,000 gas it leaves no execution budget for an internal ETH transfer.
  const plainNativeTransfer =
    local.kind === "native-transfer" && local.gasLimit === 21_000n;
  const callValueBaseUnits =
    !plainNativeTransfer && local.nativeValueBaseUnits > 0n
      ? local.nativeValueBaseUnits
      : undefined;
  if (replacement?.state === "confirmed") {
    return {
      title: "Asset changes",
      note:
        replacement.replacementKind === "cancel"
          ? "A cancellation superseded this transaction."
          : "A speed-up superseded this transaction.",
      rows: [],
      callValueBaseUnits,
    };
  }
  if (detail.status === "failed") {
    return {
      title: "Asset changes",
      note: "This transaction reverted. A network fee can still apply.",
      rows: [],
      callValueBaseUnits,
    };
  }

  const confirmed = detail.status === "confirmed";
  const debitedToken = local.erc20;
  const deltas: { token: string | null; delta: bigint }[] = [];
  if (confirmed) {
    for (const { token, delta } of balanceChanges?.tokens ?? []) {
      deltas.push({ token, delta: BigInt(delta) });
    }
  } else if (
    debitedToken &&
    debitedToken.recipient !== local.from &&
    debitedToken.amountBaseUnits > 0n
  ) {
    deltas.push({
      token: debitedToken.tokenContract,
      delta: -debitedToken.amountBaseUnits,
    });
  }

  const nativeDelta =
    confirmed && balanceChanges?.nativeDelta !== undefined
      ? BigInt(balanceChanges.nativeDelta)
      : (plainNativeTransfer ||
            (!confirmed && local.kind === "native-transfer")) &&
          local.from !== local.to
        ? -local.nativeValueBaseUnits
        : 0n;
  if (nativeDelta !== 0n) deltas.push({ token: null, delta: nativeDelta });

  const rows = deltas
    .sort((left, right) => Number(left.delta > 0n) - Number(right.delta > 0n))
    .map(({ token, delta }) => {
      const incoming = delta > 0n;
      const units = incoming ? delta : -delta;
      const metadata = token
        ? ((token.toLowerCase() === debitedToken?.tokenContract.toLowerCase()
            ? tokenPresentation
            : undefined) ??
          findReviewedTokenCatalogEntry(local.chainId, token)?.definition)
        : detail.chain.nativeCurrency;
      const amount = metadata
        ? `${formatBaseUnits(units, metadata.decimals)} ${metadata.symbol}`
        : `${units} ${token ? "token" : "native"} base units`;
      return {
        key: token ?? "native",
        label: incoming ? "You receive" : "You send",
        ...(token && !metadata && { detail: compactAddress(token) }),
        value: maskedValue ?? `${incoming ? "+" : "−"}${amount}`,
      };
    });

  let note: string | undefined;
  if (detail.status === "interrupted") {
    note = "The transaction was interrupted before signing.";
  } else if (!confirmed) {
    note = rows.length
      ? "Final changes are pending."
      : "No balance estimate available.";
  } else if (detail.freshness === "stale") {
    note = "Last observed receipt. Wren could not refresh it.";
  } else if (balanceChanges?.omittedTokenChanges) {
    note = "Some token changes were omitted. Native changes may be incomplete.";
  } else if (rows.length === 0) {
    note =
      balanceChanges?.nativeDelta === "0" || plainNativeTransfer
        ? "No asset balance changes observed."
        : balanceChanges?.zeroTokenChanges?.length
          ? "No token balance changes observed. Native balance change is unavailable from this receipt."
          : "No balance changes could be determined from this receipt.";
  } else if (
    !plainNativeTransfer &&
    balanceChanges?.nativeDelta === undefined
  ) {
    note = "Native balance change is unavailable from this receipt.";
  }

  return {
    title: confirmed ? "Observed changes" : "Estimated changes",
    rows,
    note,
    callValueBaseUnits:
      nativeDelta === -local.nativeValueBaseUnits
        ? undefined
        : callValueBaseUnits,
  };
}
