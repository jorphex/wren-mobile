const MAX_UINT256 = (1n << 256n) - 1n;
const MAX_AMOUNT_INPUT_LENGTH = 512;
const DECIMAL_AMOUNT = /^(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)$/;

export const NATIVE_SEND_VALIDATION = Object.freeze({
  AmountInvalid: "amount-invalid",
} as const);

export type NativeSendValidationCode =
  (typeof NATIVE_SEND_VALIDATION)[keyof typeof NATIVE_SEND_VALIDATION];

export class NativeSendValidationError extends Error {
  constructor(readonly code: NativeSendValidationCode) {
    super(code);
    this.name = "NativeSendValidationError";
  }
}

/** Parse a user-entered decimal amount exactly, without floating point. */
export function parseNativeSendAmount(
  value: unknown,
  decimals: unknown,
): bigint {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > MAX_AMOUNT_INPUT_LENGTH ||
    !DECIMAL_AMOUNT.test(value) ||
    typeof decimals !== "number" ||
    !Number.isInteger(decimals) ||
    decimals < 0 ||
    decimals > 255
  ) {
    throw new NativeSendValidationError(NATIVE_SEND_VALIDATION.AmountInvalid);
  }

  const [whole = "0", fraction = ""] = value.split(".");
  if (fraction.length > decimals) {
    throw new NativeSendValidationError(NATIVE_SEND_VALIDATION.AmountInvalid);
  }

  const digits = `${whole || "0"}${fraction.padEnd(decimals, "0")}`.replace(
    /^0+(?=[0-9])/,
    "",
  );
  const amount = BigInt(digits);
  if (amount < 0n || amount > MAX_UINT256) {
    throw new NativeSendValidationError(NATIVE_SEND_VALIDATION.AmountInvalid);
  }
  return amount;
}
