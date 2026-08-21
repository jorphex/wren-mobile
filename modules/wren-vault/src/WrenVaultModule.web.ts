import { NativeModule, registerWebModule } from "expo";

import type {
  WrenVaultSecretFlowRequest,
  WrenVaultSecretFlowResult,
  WrenVaultDeletionResult,
  WrenVaultReconciliationSnapshot,
  WrenVaultReconciliationResult,
  WrenVaultSeedAccountDerivationRequest,
  WrenVaultSeedAccountDerivationResult,
  WrenVaultStatus,
  WrenVaultSignNextWalletCallRequest,
  WrenVaultSignNextWalletCallResult,
  WrenVaultWalletCallBundleReviewRequest,
  WrenVaultWalletCallBundleReviewResult,
  WrenVaultEarnWorkflowSigningRequest,
  WrenVaultEarnWorkflowSigningResult,
} from "./WrenVault.types";

// WrenVaultModule is not available on the web platform.
class WrenVaultModule extends NativeModule {
  async getStatusAsync(): Promise<WrenVaultStatus> {
    throw new Error("WrenVault is unavailable on web");
  }

  async reconcileAsync(
    _snapshot: WrenVaultReconciliationSnapshot,
  ): Promise<WrenVaultReconciliationResult> {
    throw new Error("WrenVault is unavailable on web");
  }

  async presentSecretFlowAsync(
    _request: WrenVaultSecretFlowRequest,
  ): Promise<WrenVaultSecretFlowResult> {
    throw new Error("WrenVault is unavailable on web");
  }

  async deriveSeedAccountAsync(
    _request: WrenVaultSeedAccountDerivationRequest,
  ): Promise<WrenVaultSeedAccountDerivationResult> {
    throw new Error("WrenVault is unavailable on web");
  }

  async deleteAuthorizedVaultAsync(
    _vaultId: string,
  ): Promise<WrenVaultDeletionResult> {
    throw new Error("WrenVault is unavailable on web");
  }

  async lockAsync(): Promise<void> {
    throw new Error("WrenVault is unavailable on web");
  }

  async presentWalletCallBundleReviewAsync(
    _request: WrenVaultWalletCallBundleReviewRequest,
  ): Promise<WrenVaultWalletCallBundleReviewResult> {
    throw new Error("WrenVault is unavailable on web");
  }

  async signNextWalletCallAsync(
    _request: WrenVaultSignNextWalletCallRequest,
  ): Promise<WrenVaultSignNextWalletCallResult> {
    throw new Error("WrenVault is unavailable on web");
  }

  async cancelWalletCallSessionAsync(_sessionId: string): Promise<void> {
    throw new Error("WrenVault is unavailable on web");
  }

  async earnWorkflow(
    _request: WrenVaultEarnWorkflowSigningRequest,
  ): Promise<WrenVaultEarnWorkflowSigningResult> {
    throw new Error("WrenVault is unavailable on web");
  }
}

export default registerWebModule(WrenVaultModule, "WrenVault");
