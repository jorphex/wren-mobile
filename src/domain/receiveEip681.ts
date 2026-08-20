import { getAddress } from "ethers";

import { canonicalizeEip155ChainId, type Eip155ChainId } from "./chain";

/**
 * Produces the deliberately minimal EIP-681 payment URI used by Receive.
 * It names an EVM account and network only: no function, amount, or query
 * data can be introduced by callers.
 */
export function createReceivePaymentUri(
  address: string,
  chainId: Eip155ChainId,
): `ethereum:${string}@${string}` {
  const checksummedAddress = getAddress(address);
  const canonicalChainId = canonicalizeEip155ChainId(chainId);
  const decimalChainId = canonicalChainId.slice("eip155:".length);

  return `ethereum:${checksummedAddress}@${decimalChainId}`;
}
