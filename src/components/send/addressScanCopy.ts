import type { AddressQrRejectionReason } from "../../domain/addressQr";

export function addressQrRejectionCopy(
  reason: AddressQrRejectionReason,
): string {
  switch (reason) {
    case "empty":
      return "This QR code is empty.";
    case "oversize":
      return "This QR code is too long to be a recipient address.";
    case "malformed-address":
    case "zero-address":
      return "This QR does not contain a usable wallet address.";
    case "function":
    case "payment-request":
    case "query":
      return "Payment URIs with amounts, functions, or query parameters are not accepted here.";
    case "malformed-chain":
      return "The network in this address URI is invalid.";
    case "unsupported":
      return "This QR code is not a recipient address.";
  }
}
