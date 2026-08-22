import { classifyNativeSecretFlowFailure } from "./nativeSecretFlowFailure";

export function nativeSecretFlowFailureMessage(error: unknown): string {
  switch (classifyNativeSecretFlowFailure(error)) {
    case "device-lock-required":
      return "Set a secure screen lock in Android settings, then try again.";
    case "busy":
      return "Another protected wallet action is open. Finish or close it, then try again.";
    case "duplicate":
      return "This account is already in Wren. Nothing was changed.";
    case "recovery-required":
      return "Finish the wallet already saved on this device before adding another.";
    case "refresh-required":
      return "Wallet status is not ready yet. Try again.";
    case "interrupted":
      return "The protected wallet action was cancelled. Nothing was added.";
    case "failed":
      return "Wren couldn’t complete secure wallet setup. Nothing was added.";
  }
}
