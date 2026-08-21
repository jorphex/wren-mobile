import { parseEip7702AccountCode } from "./eip7702Awareness";

export type Eip7702ReceiptOutcome = "successful" | "failed";
export type Eip7702ClearanceOutcome = "cleared" | "not-cleared";

export interface Eip7702ClearanceEvidence {
  readonly receipt: Eip7702ReceiptOutcome;
  readonly clearance: Eip7702ClearanceOutcome;
  readonly transactionHash: `0x${string}`;
  readonly blockNumber: `0x${string}`;
  readonly blockHash: `0x${string}`;
  readonly observedCodeHash: `0x${string}`;
}

const HASH = /^0x[0-9a-f]{64}$/;
const QUANTITY = /^0x(?:0|[1-9a-f][0-9a-f]*)$/;

/** Receipt outcome and code clearance are deliberately independent. */
export function createEip7702ClearanceEvidence(input: {
  readonly receiptStatus: unknown;
  readonly transactionHash: unknown;
  readonly blockNumber: unknown;
  readonly blockHash: unknown;
  readonly authorityCode: unknown;
}): Eip7702ClearanceEvidence {
  if (
    (input.receiptStatus !== "0x0" && input.receiptStatus !== "0x1") ||
    typeof input.transactionHash !== "string" ||
    !HASH.test(input.transactionHash) ||
    typeof input.blockNumber !== "string" ||
    !QUANTITY.test(input.blockNumber) ||
    typeof input.blockHash !== "string" ||
    !HASH.test(input.blockHash)
  ) {
    throw new Error("Invalid EIP-7702 clearance evidence");
  }
  const code = parseEip7702AccountCode(input.authorityCode);
  return Object.freeze({
    receipt: input.receiptStatus === "0x1" ? "successful" : "failed",
    clearance: code.kind === "empty" ? "cleared" : "not-cleared",
    transactionHash: input.transactionHash as `0x${string}`,
    blockNumber: input.blockNumber as `0x${string}`,
    blockHash: input.blockHash as `0x${string}`,
    observedCodeHash: code.codeHash as `0x${string}`,
  });
}
