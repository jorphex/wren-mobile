/** Canonical OP Stack GasPriceOracle predeploy used for exact L1 data-fee evidence. */
export const OP_STACK_GAS_PRICE_ORACLE =
  "0x420000000000000000000000000000000000000F" as const;

export type OpStackL1FeeEvidence = Readonly<{
  kind: "op-stack-l1-fee";
  l1Fee: bigint;
  operatorFee?: bigint;
  oracle: typeof OP_STACK_GAS_PRICE_ORACLE;
  unsignedTransaction: `0x02${string}`;
}>;

type OpStackFeeAmounts = Readonly<{
  l1Fee: bigint;
  operatorFee?: bigint | undefined;
}>;

export function opStackFeeTotal(evidence?: OpStackFeeAmounts | null): bigint {
  return evidence ? evidence.l1Fee + (evidence.operatorFee ?? 0n) : 0n;
}

export function hasOperatorFee(value: unknown): boolean {
  return (
    value !== null &&
    typeof value === "object" &&
    Object.hasOwn(value, "operatorFee")
  );
}

export function operatorFeeFingerprint(evidence: OpStackFeeAmounts): string[] {
  return evidence.operatorFee === undefined
    ? []
    : ["operator-fee", evidence.operatorFee.toString()];
}

export function encodeOpStackFeeAmounts<T>(
  evidence: OpStackFeeAmounts,
  encode: (value: bigint) => T,
): Readonly<{ l1Fee: T; operatorFee?: T }> {
  return {
    l1Fee: encode(evidence.l1Fee),
    ...(evidence.operatorFee === undefined
      ? {}
      : { operatorFee: encode(evidence.operatorFee) }),
  };
}
