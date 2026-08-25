import type { Eip155ChainId } from "../../domain/chain";

export type NetworkScope = "all" | Eip155ChainId;

export const networkScopeChooserCopy =
  "Choose one enabled network or combine balances across all of them.";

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
