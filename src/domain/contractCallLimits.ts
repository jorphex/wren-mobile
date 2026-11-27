/** Allow the full EIP-3860 initcode limit, including for standalone calldata. */
export const MAX_CONTRACT_CALL_DATA_BYTES = 49_152;
export const MAX_CONTRACT_RUNTIME_CODE_BYTES = 24_576;
/** Covers the type, remaining RLP fields, and a canonical signature. */
export const MAX_CONTRACT_CALL_TRANSACTION_BYTES =
  MAX_CONTRACT_CALL_DATA_BYTES + 256;
export const LEGACY_TRANSACTION_MAX_BYTES = 1_024;
export const GENERIC_CONTRACT_CALL_PROFILE = "single-contract-call-type2-v1";
export const WALLETCONNECT_TRANSACTION_IDENTITY = /^wc:[0-9a-f]{32}:[0-9]+$/;

export function maximumStoredTransactionBytes(profile: string): number {
  return profile === GENERIC_CONTRACT_CALL_PROFILE
    ? MAX_CONTRACT_CALL_TRANSACTION_BYTES
    : LEGACY_TRANSACTION_MAX_BYTES;
}
