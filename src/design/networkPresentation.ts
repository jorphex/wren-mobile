/** Short display names for recognized networks and their registry defaults. */
export function networkPresentationName(
  chainId: string,
  registryName: string,
): string {
  if (chainId === "eip155:1") return "Ethereum";
  if (chainId === "eip155:56" && registryName === "BNB Smart Chain")
    return "BSC";
  if (chainId === "eip155:4663" && registryName === "Robinhood Chain") {
    return "Robinhood";
  }
  return registryName;
}
