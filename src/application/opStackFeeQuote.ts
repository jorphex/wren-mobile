import { Interface, Transaction } from "ethers";

import { OP_STACK_GAS_PRICE_ORACLE } from "../domain/opStackFee";
import { anchoredStateSelector } from "../domain/rpcEvidence";

const oracle = new Interface([
  "function getL1Fee(bytes) view returns (uint256)",
  "function getOperatorFee(uint256) view returns (uint256)",
]);
const WORD = /^0x[0-9a-f]{64}$/;

export async function quoteOpStackFees(
  read: (method: string, params: readonly unknown[]) => Promise<unknown>,
  blockHash: string,
  unsignedTransaction: `0x02${string}`,
) {
  const block = anchoredStateSelector(blockHash);
  const quote = async (data: string): Promise<`0x${string}`> => {
    const value = await read("eth_call", [
      Object.freeze({ to: OP_STACK_GAS_PRICE_ORACLE, data }),
      block,
    ]);
    if (typeof value !== "string" || !WORD.test(value)) {
      throw new Error("Invalid OP Stack fee");
    }
    return `0x${BigInt(value).toString(16)}`;
  };
  const l1Fee = await quote(
    oracle.encodeFunctionData("getL1Fee", [unsignedTransaction]),
  );
  const operatorFee = await quote(
    oracle.encodeFunctionData("getOperatorFee", [
      Transaction.from(unsignedTransaction).gasLimit,
    ]),
  );
  return Object.freeze({
    kind: "op-stack-l1-fee" as const,
    l1Fee,
    operatorFee,
    oracle: OP_STACK_GAS_PRICE_ORACLE,
    unsignedTransaction,
  });
}
