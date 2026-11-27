import { formatBaseUnits } from "./balance";
import { revalidateNativeTransferPreflight } from "./nativeTransferPreflight";
import { opStackFeeTotal } from "./opStackFee";

/** A display-only Max quote. It is never native signing authority. */
export interface NativeMaxQuote {
  readonly phase: "native-max-quote-evidence";
  readonly confirmable: false;
  readonly signerId: string;
  readonly recipientAddress: string;
  readonly chainId: `eip155:${string}`;
  readonly amountDecimal: string;
  readonly amountBaseUnits: bigint;
  readonly evidence: Readonly<{
    readonly evaluatedAtMs: number;
    readonly expiresAtMs: number;
    readonly anchoredBalance: bigint;
    readonly pendingBalance: bigint;
    readonly executionFeeCap: bigint;
    readonly additionalFeeEstimate?: bigint;
    readonly reserveBasis: "minimum-of-anchored-and-pending";
    readonly preflightFingerprint: string;
    readonly configFingerprint: string;
  }>;
}

export class NativeMaxQuoteError extends Error {
  constructor(readonly code: "invalid-quote" | "expired" | "not-max") {
    super(code);
    this.name = "NativeMaxQuoteError";
  }
}

/** Derives a bound value only from freshly constructed canonical preflight evidence. */
export function createNativeMaxQuote(
  preflightCandidate: unknown,
): NativeMaxQuote {
  let preflight: ReturnType<typeof revalidateNativeTransferPreflight>;
  try {
    preflight = revalidateNativeTransferPreflight(preflightCandidate);
  } catch {
    throw new NativeMaxQuoteError("invalid-quote");
  }
  if (preflight.unsignedTransaction.type !== "eip1559") {
    throw new NativeMaxQuoteError("invalid-quote");
  }
  const available =
    preflight.evidence.balances.anchored < preflight.evidence.balances.pending
      ? preflight.evidence.balances.anchored
      : preflight.evidence.balances.pending;
  const additionalFee = preflight.evidence.additionalFee;
  const feeEstimate = opStackFeeTotal(additionalFee);
  const amount = available - preflight.maximumFee - feeEstimate;
  if (amount <= 0n || preflight.amount.baseUnits !== amount) {
    throw new NativeMaxQuoteError("not-max");
  }
  return Object.freeze({
    phase: "native-max-quote-evidence",
    confirmable: false,
    signerId: preflight.signer.id,
    recipientAddress: preflight.recipient.address,
    chainId: preflight.chain.id,
    amountDecimal: formatBaseUnits(amount, preflight.chain.currency.decimals),
    amountBaseUnits: amount,
    evidence: Object.freeze({
      evaluatedAtMs: preflight.evidence.evaluatedAtMs,
      expiresAtMs: preflight.evidence.expiresAtMs,
      anchoredBalance: preflight.evidence.balances.anchored,
      pendingBalance: preflight.evidence.balances.pending,
      executionFeeCap: preflight.maximumFee,
      ...(additionalFee ? { additionalFeeEstimate: feeEstimate } : {}),
      reserveBasis: "minimum-of-anchored-and-pending",
      preflightFingerprint: preflight.fingerprint,
      configFingerprint: preflight.evidence.configFingerprint,
    }),
  });
}
