export type NativeSecretFlowFailure =
  | "device-lock-required"
  | "busy"
  | "duplicate"
  | "recovery-required"
  | "refresh-required"
  | "interrupted"
  | "failed";

/**
 * Deliberately coarse route-facing classification. Native cancellation remains
 * a normal flow result; thrown values disclose no secret or platform detail.
 */
export function classifyNativeSecretFlowFailure(
  error: unknown,
): NativeSecretFlowFailure {
  let code: unknown;
  try {
    code =
      typeof error === "object" && error !== null && "code" in error
        ? (error as { readonly code?: unknown }).code
        : undefined;
  } catch {
    return "failed";
  }
  switch (code) {
    case "E_SECRET_FLOW_DEVICE_LOCK_REQUIRED":
      return "device-lock-required";
    case "E_SECRET_FLOW_BUSY":
      return "busy";
    case "E_SECRET_FLOW_DUPLICATE":
    case "E_KEYSTORE_DUPLICATE":
      return "duplicate";
    case "E_SECRET_FLOW_RECOVERY_REQUIRED":
    case "recovery-required":
      return "recovery-required";
    case "E_SECRET_FLOW_RECONCILIATION_REQUIRED":
      return "refresh-required";
    case "E_SECRET_FLOW_AUTHENTICATION":
    case "E_SECRET_FLOW_CAPTURED":
    case "E_SECRET_FLOW_INTERRUPTED":
      return "interrupted";
    default:
      return "failed";
  }
}
