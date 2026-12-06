const METHOD_LABELS: Readonly<Record<string, string>> = Object.freeze({
  eth_accounts: "View address",
  eth_requestAccounts: "View address",
  personal_sign: "Sign message",
  eth_signTypedData_v3: "Sign structured message (older format)",
  eth_signTypedData_v4: "Sign structured message",
  eth_sendTransaction: "Send transaction",
  wallet_sendCalls: "Send bundled transactions",
  wallet_getCallsStatus: "Check transaction status",
  wallet_showCallsStatus: "Show transaction status",
  wallet_getCapabilities: "View wallet capabilities",
  wallet_switchEthereumChain: "Switch network",
  wallet_addEthereumChain: "Add network",
  wallet_watchAsset: "Add token",
  wallet_getAssets: "View wallet assets",
  wallet_getPermissions: "View permissions",
  wallet_requestPermissions: "Request permissions",
});

function presentWalletConnectMethod(method: string): string {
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
