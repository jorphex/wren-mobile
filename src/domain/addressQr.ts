import { getAddress } from "ethers";

import { canonicalizeEip155ChainId } from "./chain";

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

/** Exact upper bound of Wren's address + uint256 chain + uint256 value URI. */
export const MAX_ADDRESS_QR_LENGTH = 215;

export type AddressQrRejectionReason =
  | "empty"
  | "oversize"
  | "payment-request"
  | "function"
  | "query"
  | "malformed-address"
  | "zero-address"
  | "malformed-chain"
  | "unsupported";

export type ParsedAddressQr = Readonly<{
  readonly kind: "address";
  /** The canonical checksum address. This remains the value a sender must use. */
  readonly address: string;
  /** Present only when the QR explicitly supplied an EIP-155 chain. */
  readonly chainId?: string;
  /** Present only for the exact native `value` request admitted by native Send. */
  readonly nativeValueBaseUnits?: bigint;
  readonly format: "bare" | "ethereum-uri";
}>;

export type AddressQrParseMode = "address-only" | "native-payment";

export type AddressQrParseResult =
  | ParsedAddressQr
  | Readonly<{
      readonly kind: "rejected";
      readonly reason: AddressQrRejectionReason;
    }>;

export type AddressQrChainMatch =
  | Readonly<{ readonly kind: "matched"; readonly value: ParsedAddressQr }>
  | Readonly<{
      readonly kind: "chain-mismatch";
      readonly expectedChainId: string;
      readonly scannedChainId: string;
    }>;

function rejected(reason: AddressQrRejectionReason): AddressQrParseResult {
  return Object.freeze({ kind: "rejected", reason });
}

function parseAddress(candidate: string): AddressQrParseResult | string {
  if (!/^0x[0-9a-fA-F]{40}$/.test(candidate)) {
    return rejected("malformed-address");
  }
  try {
    const address = getAddress(candidate);
    return address === ZERO_ADDRESS ? rejected("zero-address") : address;
  } catch {
    return rejected("malformed-address");
  }
}

/**
 * Accept address-only EVM QRs, including Wren's chain-neutral
 * `ethereum:<address>` form. Native Send may explicitly opt into the one
 * amount-bearing form Wren Receive emits. This is not a general EIP-681
 * parser: functions, tokens, arbitrary query keys, and ambiguous values stay
 * outside recipient authority.
 */
export function parseAddressQr(
  candidate: unknown,
  mode: AddressQrParseMode = "address-only",
): AddressQrParseResult {
  if (typeof candidate !== "string" || candidate.length === 0) {
    return rejected("empty");
  }
  if (candidate.length > MAX_ADDRESS_QR_LENGTH) return rejected("oversize");
  if (candidate.startsWith("ethereum:")) {
    const body = candidate.slice("ethereum:".length);
    if (body.includes("/")) return rejected("function");
    const queryDelimiter = body.indexOf("?");
    if (queryDelimiter !== body.lastIndexOf("?")) return rejected("query");
    const authority =
      queryDelimiter === -1 ? body : body.slice(0, queryDelimiter);
    const query =
      queryDelimiter === -1 ? undefined : body.slice(queryDelimiter + 1);
    const delimiter = authority.indexOf("@");
    if (delimiter !== authority.lastIndexOf("@")) {
      return rejected("malformed-chain");
    }
    const rawAddress =
      delimiter === -1 ? authority : authority.slice(0, delimiter);
    const address = parseAddress(rawAddress);
    if (typeof address !== "string") return address;
    if (delimiter === -1) {
      if (query !== undefined) return rejected("payment-request");
      return Object.freeze({
        kind: "address",
        address,
        format: "ethereum-uri",
      });
    }
    if (delimiter === 0) return rejected("malformed-address");
    const rawChainId = authority.slice(delimiter + 1);
    if (!/^[1-9][0-9]*$/.test(rawChainId)) return rejected("malformed-chain");
    let chainId: string;
    try {
      chainId = canonicalizeEip155ChainId(`eip155:${rawChainId}`);
    } catch {
      return rejected("malformed-chain");
    }
    if (query !== undefined) {
      const match = /^value=(0|[1-9][0-9]*)$/u.exec(query);
      if (!match?.[1]) return rejected("query");
      if (mode !== "native-payment") return rejected("payment-request");
      try {
        const nativeValueBaseUnits = BigInt(match[1]);
        if (nativeValueBaseUnits > (1n << 256n) - 1n) {
          return rejected("query");
        }
        return Object.freeze({
          kind: "address",
          address,
          chainId,
          nativeValueBaseUnits,
          format: "ethereum-uri",
        });
      } catch {
        return rejected("query");
      }
    }
    return Object.freeze({
      kind: "address",
      address,
      chainId,
      format: "ethereum-uri",
    });
  }
  if (candidate.startsWith("wc:")) return rejected("unsupported");
  if (candidate.includes(":")) return rejected("payment-request");
  const address = parseAddress(candidate);
  if (typeof address !== "string") return address;
  return Object.freeze({ kind: "address", address, format: "bare" });
}

/**
 * Preserve an explicit chain mismatch as evidence for the caller to display.
 * Its result omits the scanned address so callers cannot promote a mismatch
 * into recipient authority.
 */
export function matchAddressQrChain(
  value: ParsedAddressQr,
  expectedChainId: string,
): AddressQrChainMatch {
  if (
    value.chainId !== undefined &&
    (typeof expectedChainId !== "string" || value.chainId !== expectedChainId)
  ) {
    return Object.freeze({
      kind: "chain-mismatch",
      expectedChainId,
      scannedChainId: value.chainId,
    });
  }
  return Object.freeze({ kind: "matched", value });
}
