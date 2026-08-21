export function activityNetworkLabel(chainId: string): string {
  if (chainId === "eip155:1") return "Mainnet";
  if (chainId === "eip155:11155111") return "Sepolia";
  return `Network ${chainId.slice("eip155:".length)}`;
}

export function activityNativeSymbol(chainId: string): string {
  if (chainId === "eip155:1") return "ETH";
  if (chainId === "eip155:11155111") return "sepETH";
  return "native units";
}
