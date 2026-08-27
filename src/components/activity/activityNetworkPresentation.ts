import { DEFAULT_EVM_CHAINS } from "../../domain/chain";

export function activityNetworkLabel(chainId: string): string {
  if (chainId === "eip155:1") return "Ethereum";
  if (chainId === "eip155:11155111") return "Ethereum Sepolia";
  const builtin = DEFAULT_EVM_CHAINS.find((chain) => chain.id === chainId);
  if (builtin) return builtin.name;
  return `EIP-155 ${chainId.slice("eip155:".length)}`;
}

export function activityNativeSymbol(chainId: string): string {
  return (
    DEFAULT_EVM_CHAINS.find((chain) => chain.id === chainId)?.nativeCurrency
      .symbol ?? "native units"
  );
}
