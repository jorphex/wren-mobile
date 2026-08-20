import { getAddress } from "ethers";

import { canonicalizeEip155ChainId } from "./chain";

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

/** QR scanner input is untrusted; reject payloads larger than a plain EIP-681 address URI. */
export const MAX_ADDRESS_QR_LENGTH = 160;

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
  readonly format: "bare" | "ethereum-uri";
}>;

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
 * Accept only a bare EVM address or exactly `ethereum:<address>@<chainId>`.
 * This deliberately does not implement the wider EIP-681 payment-request
 * grammar: amount, function, token, and query-bearing payloads are not
 * recipient authority.
 */
export function parseAddressQr(candidate: unknown): AddressQrParseResult {
  if (typeof candidate !== "string" || candidate.length === 0) {
    return rejected("empty");
  }
  if (candidate.length > MAX_ADDRESS_QR_LENGTH) return rejected("oversize");
  if (candidate.includes("?")) return rejected("query");
  if (candidate.startsWith("ethereum:")) {
    const body = candidate.slice("ethereum:".length);
    if (body.includes("/")) return rejected("function");
    const delimiter = body.indexOf("@");
    if (delimiter <= 0 || delimiter !== body.lastIndexOf("@")) {
      return delimiter === -1
        ? rejected("payment-request")
        : rejected("malformed-chain");
    }
    const rawAddress = body.slice(0, delimiter);
    const rawChainId = body.slice(delimiter + 1);
    if (!/^[1-9][0-9]*$/.test(rawChainId)) return rejected("malformed-chain");
    let chainId: string;
    try {
      chainId = canonicalizeEip155ChainId(`eip155:${rawChainId}`);
    } catch {
      return rejected("malformed-chain");
    }
    const address = parseAddress(rawAddress);
    if (typeof address !== "string") return address;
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
