import type { Eip155ChainId } from "../../domain/chain";

export type NetworkScope = "all" | Eip155ChainId;

export const networkScopeChooserCopy =
  "Show one network or combine all enabled networks.";

export function networkScopeChooserPresentation(networkName: string) {
  return Object.freeze({
    all: Object.freeze({
      accessibilityHint: "Shows balances from every enabled network",
      label: "All networks",
    }),
    network: Object.freeze({
      accessibilityHint: `Shows balances only on ${networkName}`,
      label: networkName,
    }),
  });
}
