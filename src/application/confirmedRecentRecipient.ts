import { Transaction } from "ethers";

import type { TransactionOperation } from "../adapters/sqlite/transactionOperations";
import { decodeErc20TransferCalldata } from "../domain/erc20TransferPreflight";
import {
  canonicalRecentRecipient,
  type RecentRecipient,
} from "../domain/recentRecipients";

/**
 * Admission boundary for convenience history. It accepts only the two local
 * send profiles after an observed successful receipt. WalletConnect, incoming
 * activity, generic contract calls, failures, and uncertain submissions have
 * no route through this function.
 */
export function confirmedLocalSendRecentRecipient(
  operation: TransactionOperation,
  observed: Readonly<{
    readonly status: "confirmed";
    readonly receiptStatus: "0x1";
    readonly confirmedAt: number;
  }>,
): RecentRecipient | undefined {
  if (
    observed.status !== "confirmed" ||
    observed.receiptStatus !== "0x1" ||
    (operation.profile !== "native-transfer-type2-v1" &&
      operation.profile !== "erc20-transfer-type2-v1")
  ) {
    return;
  }
  let transaction: Transaction;
  try {
    transaction = Transaction.from(operation.unsignedTransaction);
  } catch {
    return;
  }
  const address =
    operation.profile === "native-transfer-type2-v1"
      ? transaction.to
      : decodeErc20TransferCalldata(transaction.data).recipient;
  if (!address) return;
  return canonicalRecentRecipient({
    accountId: operation.signerId,
    chainId: operation.chainId,
    address,
    confirmedAt: observed.confirmedAt,
  });
}
