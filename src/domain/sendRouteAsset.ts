import { chainSigningProfile } from "./chainSigningProfiles";
import { getAddress, ZeroAddress } from "ethers";

import { canonicalizeEip155ChainId, type Eip155ChainId } from "./chain";

export function isSendSupportedChain(
  chainId: string,
  kind: "native" | "erc20" = "native",
): chainId is Eip155ChainId {
  return (
    chainSigningProfile(
      chainId,
      kind === "native" ? "native-transfer" : "erc20-transfer",
    ) !== undefined
  );
}

export type SendRouteAsset =
  | { readonly kind: "native"; readonly chainId?: Eip155ChainId }
  | { readonly kind: "invalid" }
  | {
      readonly kind: "erc20";
      readonly chainId: Eip155ChainId;
      readonly contractAddress: string;
    };

/** Parses only the exact internal ERC-20 route identity; it grants no transfer authority. */
export function parseSendRouteAsset(input: {
  readonly asset: unknown;
  readonly chainId: unknown;
  readonly contractAddress: unknown;
}): SendRouteAsset {
  if (
    input.asset === undefined &&
    input.chainId === undefined &&
    input.contractAddress === undefined
  ) {
    return Object.freeze({ kind: "native" });
  }
  const one = (value: unknown) =>
    typeof value === "string" ? value : undefined;
  const asset = one(input.asset);
  const chainCandidate = one(input.chainId);
  const contractCandidate = one(input.contractAddress);
  if (asset === "native" && chainCandidate && contractCandidate === undefined) {
    try {
      return Object.freeze({
        kind: "native" as const,
        chainId: canonicalizeEip155ChainId(chainCandidate),
      });
    } catch {
      return Object.freeze({ kind: "invalid" });
    }
  }
  if (asset !== "erc20" || !chainCandidate || !contractCandidate) {
    return Object.freeze({ kind: "invalid" });
  }
  try {
    const chainId = canonicalizeEip155ChainId(chainCandidate);
    const contractAddress = getAddress(contractCandidate);
    if (
      contractAddress !== contractCandidate ||
      contractAddress === ZeroAddress
    ) {
      return Object.freeze({ kind: "invalid" });
    }
    return Object.freeze({ kind: "erc20", chainId, contractAddress });
  } catch {
    return Object.freeze({ kind: "invalid" });
  }
}
