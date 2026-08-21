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
  WrenVaultEip1559ReplacementSigningRequest,
  WrenVaultEip1559ReplacementSigningResult,
  WrenVaultSweepCallSigningRequest,
  WrenVaultSweepCallSigningResult,
  WrenVaultEip712V3SignRequest,
  WrenVaultEip712V3SignResult,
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

  async presentEip712V3SigningFlowAsync(
    _request: WrenVaultEip712V3SignRequest,
  ): Promise<WrenVaultEip712V3SignResult> {
    throw new Error("WrenVault is unavailable on web");
  }

  async cancelEip712V3SigningFlowAsync(_identity: string): Promise<void> {
    throw new Error("WrenVault is unavailable on web");
  }

  async cancelNativeTransferSigningFlowAsync(
    _operationId: string,
  ): Promise<void> {
    throw new Error("WrenVault is unavailable on web");
  }

  async cancelContractCallSigningFlowAsync(
    _operationId: string,
  ): Promise<void> {
    throw new Error("WrenVault is unavailable on web");
  }

  async cancelErc20TransferSigningFlowAsync(
    _operationId: string,
  ): Promise<void> {
    throw new Error("WrenVault is unavailable on web");
  }

  async presentEip1559ReplacementSigningFlowAsync(
    _request: WrenVaultEip1559ReplacementSigningRequest,
  ): Promise<WrenVaultEip1559ReplacementSigningResult> {
    throw new Error("WrenVault is unavailable on web");
  }

  async cancelEip1559ReplacementSigningFlowAsync(
    _operationId: string,
  ): Promise<void> {
    throw new Error("WrenVault is unavailable on web");
  }

  async presentSweepCallSigningFlowAsync(
    _request: WrenVaultSweepCallSigningRequest,
  ): Promise<WrenVaultSweepCallSigningResult> {
    throw new Error("WrenVault is unavailable on web");
  }

  async cancelSweepCallSigningFlowAsync(_operationId: string): Promise<void> {
    throw new Error("WrenVault is unavailable on web");
  }

  async clearSweepContinuationAsync(
    _continuationSessionId: string,
  ): Promise<void> {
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

  async cancelEarnWorkflowSigningFlowAsync(
    _operationId: string,
  ): Promise<void> {
    throw new Error("WrenVault is unavailable on web");
  }
}

export default registerWebModule(WrenVaultModule, "WrenVault");
