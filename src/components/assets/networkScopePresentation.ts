export type NetworkScope = "home" | "all";

export const networkScopeChooserCopy =
  "Changes only what you see. Sending stays on the Home network. Connected apps keep approved network access.";

export function networkScopeChooserPresentation(homeNetworkName: string) {
  return Object.freeze({
    all: Object.freeze({
      accessibilityHint: "Shows balances from every enabled network",
      label: "All networks",
    }),
    home: Object.freeze({
      accessibilityHint: `Shows balances only on ${homeNetworkName}`,
      label: homeNetworkName,
    }),
  });
}
