import type { Eip155ChainId } from "./chain";
import { findReviewedTokenCatalogEntry } from "./reviewedTokenCatalog";
import { decodeTokenAuthorization } from "./tokenAuthorization";
import type { WalletConnectTransaction } from "./walletConnectTransaction";

export function editableWalletConnectApproval(
  chainId: Eip155ChainId,
  transaction: WalletConnectTransaction,
) {
  if (transaction.to === null || transaction.value !== 0n) return;
  const authorization = decodeTokenAuthorization(transaction.data);
  if (authorization?.kind !== "approval") return;
  const token = findReviewedTokenCatalogEntry(
    chainId,
    transaction.to,
  )?.definition;
  if (!token) return;
  return Object.freeze({
    token,
    spender: authorization.spender,
    amount: authorization.amount,
  });
}

export function walletConnectApprovalData(
  chainId: Eip155ChainId,
  transaction: WalletConnectTransaction,
  amount: bigint,
): `0x${string}` {
  const review = editableWalletConnectApproval(chainId, transaction);
  if (
    !review ||
    typeof amount !== "bigint" ||
    amount < 0n ||
    amount > review.amount
  )
    throw new Error("Invalid approval amount");
  return `${transaction.data.slice(0, 74) as `0x${string}`}${amount.toString(16).padStart(64, "0")}`;
}
