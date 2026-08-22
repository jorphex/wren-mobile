const METHOD_LABELS: Readonly<Record<string, string>> = Object.freeze({
  eth_accounts: "View address",
  eth_requestAccounts: "View address",
  personal_sign: "Sign message",
  eth_signTypedData_v3: "Sign typed data (legacy)",
  eth_signTypedData_v4: "Sign typed data",
  eth_sendTransaction: "Send transaction",
  wallet_sendCalls: "Send calls",
  wallet_getCallsStatus: "View call status",
  wallet_showCallsStatus: "Show call status",
  wallet_getCapabilities: "View wallet capabilities",
  wallet_switchEthereumChain: "Switch network",
  wallet_addEthereumChain: "Add network",
  wallet_watchAsset: "Add token",
  wallet_getAssets: "View wallet assets",
  wallet_getPermissions: "View session permissions",
  wallet_requestPermissions: "Request session permissions",
});

export function presentWalletConnectMethod(method: string): string {
  return METHOD_LABELS[method] ?? method;
}

export function presentWalletConnectMethods(
  methods: readonly string[],
): string {
  return (
    [...new Set(methods.map(presentWalletConnectMethod))].join(", ") || "None"
  );
}

export function ungrantedWalletConnectValues(
  requested: readonly string[],
  granted: readonly string[],
): readonly string[] {
  const grantSet = new Set(granted);
  return Object.freeze(requested.filter((value) => !grantSet.has(value)));
}

/** Exact requested intersection; unsupported wallet capability is never implied. */
export function grantedWalletConnectValues(
  requested: readonly string[],
  grantable: readonly string[],
): readonly string[] {
  const grantSet = new Set(grantable);
  return Object.freeze(requested.filter((value) => grantSet.has(value)));
}
