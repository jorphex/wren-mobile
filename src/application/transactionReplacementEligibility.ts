import { Transaction } from "ethers";
import type { TransactionOperation } from "../adapters/sqlite/transactionOperations";
import { createEip1559Envelope } from "../domain/eip1559Envelope";

const ELIGIBLE_CHAINS = new Set(["eip155:1", "eip155:11155111", "eip155:8453"]);
const ELIGIBLE_PROFILES = new Set([
  "native-transfer-type2-v1",
  "erc20-transfer-type2-v1",
  "single-contract-call-type2-v1",
]);

/** Presentation eligibility must include the same envelope limits as admission. */
export function isReplacementEnvelopeSupported(
  operation: Pick<
    TransactionOperation,
    "state" | "hash" | "chainId" | "profile" | "unsignedTransaction"
  >,
): boolean {
  if (
    operation.state !== "submitted" ||
    operation.hash === null ||
    !ELIGIBLE_CHAINS.has(operation.chainId) ||
    !ELIGIBLE_PROFILES.has(operation.profile)
  )
    return false;
  try {
    const transaction = Transaction.from(operation.unsignedTransaction);
    if (
      transaction.type !== 2 ||
      transaction.signature !== null ||
      transaction.chainId !== BigInt(operation.chainId.slice(7)) ||
      transaction.accessList?.length !== 0
    )
      return false;
    const envelope = createEip1559Envelope({
      chainId: operation.chainId,
      nonce: BigInt(transaction.nonce),
      to: transaction.to,
      value: transaction.value,
      data: transaction.data,
      gasLimit: transaction.gasLimit,
      maxFeePerGas: transaction.maxFeePerGas,
      maxPriorityFeePerGas: transaction.maxPriorityFeePerGas,
    });
    return envelope.unsignedSerialized === operation.unsignedTransaction;
  } catch {
    return false;
  }
}
