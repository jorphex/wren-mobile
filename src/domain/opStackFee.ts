/** Canonical OP Stack GasPriceOracle predeploy used for exact L1 data-fee evidence. */
export const OP_STACK_GAS_PRICE_ORACLE =
  "0x420000000000000000000000000000000000000F" as const;

export type OpStackL1FeeEvidence = Readonly<{
  kind: "op-stack-l1-fee";
  l1Fee: bigint;
  oracle: typeof OP_STACK_GAS_PRICE_ORACLE;
  unsignedTransaction: `0x02${string}`;
}>;
