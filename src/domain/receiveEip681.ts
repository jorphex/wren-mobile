import { getAddress } from "ethers";

import { canonicalizeEip155ChainId, type Eip155ChainId } from "./chain";

const UINT256_MAX = (1n << 256n) - 1n;
const DECIMAL_AMOUNT = /^(?:0|[1-9][0-9]*)(?:\.([0-9]+))?$/u;

export class ReceiveAmountValidationError extends Error {
  constructor() {
    super("Invalid receive amount");
    this.name = "ReceiveAmountValidationError";
  }
}

function invalidAmount(): never {
  throw new ReceiveAmountValidationError();
}

/**
 * Converts a user-entered native amount to exact base units. This deliberately
 * has no Number/float path: the value included in an EIP-681 URI is money.
 */
export function parseNativeReceiveAmount(
  candidate: unknown,
  decimals: number,
): bigint | undefined {
  if (
    typeof candidate !== "string" ||
    !Number.isSafeInteger(decimals) ||
    decimals < 0 ||
    decimals > 255 ||
    candidate.length > 160 ||
    candidate !== candidate.trim()
  ) {
    return invalidAmount();
  }
  if (candidate.length === 0) return undefined;
  const match = DECIMAL_AMOUNT.exec(candidate);
  if (!match) return invalidAmount();
  const whole = candidate.split(".", 1)[0];
  if (whole === undefined) return invalidAmount();
  const fraction = match[1] ?? "";
  if (fraction.length > decimals) return invalidAmount();
  try {
    const baseUnits =
      BigInt(whole) * 10n ** BigInt(decimals) +
      BigInt((fraction + "0".repeat(decimals)).slice(0, decimals) || "0");
    if (baseUnits > UINT256_MAX) return invalidAmount();
    return baseUnits;
  } catch {
    return invalidAmount();
  }
}

/**
 * Produces the deliberately minimal EIP-681 payment URI used by Receive.
 * It names an EVM account and network and may include only an exact native
 * base-unit value. No token, function, or arbitrary query can be introduced.
 */
export function createReceivePaymentUri(
  address: string,
  chainId: Eip155ChainId,
  amountBaseUnits?: bigint,
): `ethereum:${string}@${string}${string}` {
  const checksummedAddress = getAddress(address);
  const canonicalChainId = canonicalizeEip155ChainId(chainId);
  const decimalChainId = canonicalChainId.slice("eip155:".length);
  if (
    amountBaseUnits !== undefined &&
    (typeof amountBaseUnits !== "bigint" ||
      amountBaseUnits < 0n ||
      amountBaseUnits > UINT256_MAX)
  ) {
    return invalidAmount();
  }

  const value =
    amountBaseUnits === undefined
      ? ""
      : `?value=${amountBaseUnits.toString(10)}`;
  return `ethereum:${checksummedAddress}@${decimalChainId}${value}`;
}

/** Chain-neutral EIP-681 address URI for an EVM address shared across networks. */
export function createReceiveAddressUri(address: string): `ethereum:${string}` {
  return `ethereum:${getAddress(address)}`;
}
