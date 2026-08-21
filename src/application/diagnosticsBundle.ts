import type { EvmChainConfig } from "../domain/chain";
import type { TransactionNotificationPreference } from "../domain/transactionNotificationPreference";

export interface DiagnosticsCapabilities {
  readonly canStoreSecrets: boolean | null;
  readonly canDeriveSeedAccounts: boolean | null;
  readonly canSignPersonalMessage: boolean | null;
  readonly canSignEip712V4: boolean | null;
  readonly canSignNativeTransfer: boolean | null;
  readonly canEditEip1559Fees: boolean | null;
  readonly canSignContractCall: boolean | null;
  readonly canTransferErc20: boolean | null;
  readonly canRevokeEip7702: boolean | null;
  readonly canExecuteWalletCalls: boolean | null;
  readonly canExecuteEarnWorkflow: boolean | null;
  readonly nativeCoreSelfTestPassed: boolean | null;
  readonly walletConnectConfigured: boolean;
}

export interface SanitizedDiagnosticsInput {
  readonly appVersion: string;
  readonly databaseHealth: "available";
  readonly databaseSchemaVersion: number;
  readonly notificationPreference: TransactionNotificationPreference;
  readonly runtime: string;
  readonly capabilities: DiagnosticsCapabilities;
  readonly chains: readonly EvmChainConfig[];
}

function capability(value: boolean | null): string {
  return value === null ? "unavailable" : value ? "available" : "disabled";
}

function safeFact(value: unknown): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > 80 ||
    !/^[A-Za-z0-9 ._+-]+$/u.test(value)
  ) {
    return "unavailable";
  }
  return value;
}

/**
 * Builds a deliberately small support payload. It does not accept or emit
 * addresses, transactions, remote error text, RPC URLs, names, or topics.
 */
export function buildSanitizedDiagnosticsBundle(
  input: SanitizedDiagnosticsInput,
): string {
  const chains = [...input.chains]
    .sort((left, right) => left.id.localeCompare(right.id))
    .map((chain) => {
      const enabledEndpoints = chain.rpcEndpoints.filter(
        (endpoint) => endpoint.enabled,
      );
      return [
        `chain=${chain.id}`,
        `enabled=${chain.enabled ? "yes" : "no"}`,
        `source=${chain.source === "builtin" ? "built-in" : "custom"}`,
        `endpointHealth=not-probed`,
        `enabledEndpoints=${enabledEndpoints.length}`,
      ].join(" ");
    });
  const capabilities = input.capabilities;
  return [
    "Wren diagnostics (sanitized)",
    `appVersion=${safeFact(input.appVersion)}`,
    `runtime=${safeFact(input.runtime)}`,
    `databaseSchema=v${input.databaseSchemaVersion}`,
    `databaseHealth=${input.databaseHealth}`,
    `notifications=${input.notificationPreference}`,
    `nativeCoreSelfTest=${capability(capabilities.nativeCoreSelfTestPassed)}`,
    `secretStorage=${capability(capabilities.canStoreSecrets)}`,
    `seedDerivation=${capability(capabilities.canDeriveSeedAccounts)}`,
    `personalSigning=${capability(capabilities.canSignPersonalMessage)}`,
    `eip712Signing=${capability(capabilities.canSignEip712V4)}`,
    `nativeTransfers=${capability(capabilities.canSignNativeTransfer)}`,
    `eip1559FeeEditing=${capability(capabilities.canEditEip1559Fees)}`,
    `contractCalls=${capability(capabilities.canSignContractCall)}`,
    `erc20Transfers=${capability(capabilities.canTransferErc20)}`,
    `eip7702Revocation=${capability(capabilities.canRevokeEip7702)}`,
    `walletCalls=${capability(capabilities.canExecuteWalletCalls)}`,
    `earnWorkflow=${capability(capabilities.canExecuteEarnWorkflow)}`,
    `walletConnect=${capabilities.walletConnectConfigured ? "configured" : "not-configured"}`,
    ...chains,
    "Excluded: addresses, balances, transaction history, hashes, keys, recovery phrases, contacts, RPC URLs and fingerprints, remote errors, WalletConnect topics.",
  ].join("\n");
}
