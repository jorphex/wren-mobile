/**
 * Product-facing network names. Registry names remain untouched authority;
 * this layer only avoids presenting the ambiguous bare name "Mainnet".
 */
export function networkPresentationName(
  chainId: string,
  registryName: string,
): string {
  return chainId === "eip155:1" ? "Ethereum" : registryName;
}
