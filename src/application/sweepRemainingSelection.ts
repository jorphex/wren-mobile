import type { SweepOperationRecord } from "../adapters/sqlite/sweepOperations";
import type { SweepSelectionInput } from "../domain/sweep";

/** A replacement quote is restricted to the unsent suffix and the same recipient. */
export function sweepRemainingSelection(
  operation: SweepOperationRecord,
): SweepSelectionInput | null {
  const { evidence, recovery } = operation;
  if (
    (recovery.status !== "stopped-requires-fresh-review" &&
      recovery.status !== "confirmed-reverted") ||
    operation.calls[recovery.nextIndex]?.state === "reviewing"
  )
    return null;

  return {
    account: evidence.account,
    chainId: evidence.chainId,
    recipient: evidence.recipient,
    tokens: evidence.tokens
      .slice(recovery.nextIndex)
      .map(({ address }) => address),
    includeNative: evidence.native.selected,
  };
}
